// src/screens/ExploreScreen.jsx

import { logIgnored } from "../utils/logIgnored.js";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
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
import { prefetchRoute } from "../utils/routePrefetcher.js";

const EXPLORE_SCOPES = [
  { id: "all", label: "All Discovery", icon: Compass },
  { id: "people", label: "People", icon: Users },
  { id: "sparks", label: "Sparks", icon: Play },
  { id: "tags", label: "Trending Tags", icon: Hash },
  { id: "communities", label: "Communities", icon: Globe },
  { id: "events", label: "Events", icon: Calendar },
];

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

const SectionHeader = memo(({ title, subtitle, icon: Icon, actionLabel, onAction, isDark }) => (
  <div className="flex items-center justify-between gap-3 mb-3.5">
    <div className="flex items-center gap-3 min-w-0">
      <div
        className="w-9 h-9 rounded-2xl flex items-center justify-center text-white shrink-0 shadow-sm"
        style={{ background: BRAND_GRADIENT }}
      >
        <Icon className="w-4 h-4" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <h2 className={cn("text-base sm:text-lg font-extrabold tracking-tight truncate", isDark ? "text-white" : "text-slate-900")}>
          {title}
        </h2>
        {subtitle && (
          <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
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
          isDark
            ? "text-purple-300 hover:bg-white/[0.06]"
            : "text-arvdoul-indigo hover:bg-slate-100"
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
  const { blurEnabled, motionEnabled, tier: materialTier } = useAdaptiveMaterial();

  const viewerId = user?.uid || null;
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

  const [scope, setScope] = useState("all");
  const [quickQuery, setQuickQuery] = useState("");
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

    const [
      peopleRes,
      tagsRes,
      sparksRes,
      communitiesRes,
      eventsRes,
    ] = await Promise.allSettled([
      searchService.search("", {
        indices: ["users"],
        hitsPerPage: 16,
        sortBy: "followers_desc",
        allowEmpty: true,
        immediate: true,
        background: true,
        userId: viewerId,
      }),
      searchService.getFacetValues("posts", "hashtags", "", { hitsPerPage: 12 }),
      getVideoService().getVideoFeed(viewerId, { feedType: "sparks", limit: 8 }),
      getCommunityService().listCommunities({
        sortBy: "popular",
        viewerId,
        page: 1,
        forceRefresh: force,
      }),
      getEventService().listEvents({
        sortBy: "upcoming",
        notPast: true,
        viewerId,
        page: 1,
        forceRefresh: force,
      }),
    ]);

    if (seq !== loadSeqRef.current) return;

    let succeededCount = 0;
    let nextPeople = null;
    let nextTags = null;
    let nextSparks = null;
    let nextCommunities = null;
    let nextEvents = null;

    if (peopleRes.status === "fulfilled" && peopleRes.value?.success !== false) {
      succeededCount += 1;
      const items = (peopleRes.value?.items || [])
        .filter((u) => (u?.id || u?.uid) && (u?.id || u?.uid) !== viewerId)
        .slice(0, 16);
      nextPeople = items;
      setPeople(items);
      hydratePeopleMeta(items, viewerId);
    }

    if (tagsRes.status === "fulfilled" && Array.isArray(tagsRes.value?.facetValues)) {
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

    if (succeededCount > 0) {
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
      if (!targetId) return;
      setPeople((prev) => prev.filter((p) => (p.id || p.uid) !== targetId));
      setSparks((prev) => prev.filter((v) => (v.authorId || v.creator?.id || v.userId) !== targetId));
      setEvents((prev) => prev.filter((ev) => ev.organizerId !== targetId));
    };
    window.addEventListener("arvdoul:follow-changed", onFollowChanged);
    window.addEventListener("arvdoul:author_hidden", onAuthorHidden);
    return () => {
      window.removeEventListener("arvdoul:follow-changed", onFollowChanged);
      window.removeEventListener("arvdoul:author_hidden", onAuthorHidden);
    };
  }, [viewerId, applyFollowTransition]);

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
    if (trimmed) {
      navigate(`/search?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate("/search");
    }
  }, [quickQuery, navigate]);

  const glassCardClass = useMemo(
    () => cn(
      "rounded-3xl border transition-all duration-200",
      blurEnabled && "backdrop-blur-2xl",
      isDark
        ? (blurEnabled
            ? "bg-white/[0.05] border-white/[0.11] hover:border-white/20"
            : "bg-[#09102E] border-white/[0.11] hover:border-white/20")
        : "bg-white border-slate-200/90 shadow-sm hover:shadow-md"
    ),
    [isDark, blurEnabled]
  );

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

  return (
    <div
      data-material-tier={materialTier}
      className={cn(
        "relative min-h-screen overflow-hidden",
        isDark ? "bg-[#03071B] text-white" : "bg-[#F6F8FC] text-slate-900"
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
          className={cn(
            "p-4 sm:p-5 rounded-3xl border",
            blurEnabled && "backdrop-blur-2xl",
            isDark
              ? (blurEnabled
                  ? "bg-white/[0.05] border-white/[0.12] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                  : "bg-[#09102E] border-white/[0.12]")
              : "bg-white border-slate-200/90 shadow-sm"
          )}
          style={isDark ? { boxShadow: `0 20px 52px -20px ${brandRgba(0.24)}` } : undefined}
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shrink-0 shadow-md"
                style={{ background: BRAND_GRADIENT }}
              >
                <Compass className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg sm:text-xl font-black tracking-tight truncate">
                  Explore Arvdoul
                </h1>
                <p className={cn("text-xs sm:text-sm truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                  Discover citizens worldwide, trending hashtags, Sparks, communities &amp; events
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => loadDiscovery({ force: true })}
              disabled={refreshing}
              aria-label="Refresh discovery feeds"
              className={cn(
                "min-w-[44px] min-h-[44px] px-3 rounded-2xl border inline-flex items-center justify-center gap-1.5 text-xs font-semibold shrink-0 cursor-pointer transition-colors disabled:opacity-60",
                isDark
                  ? "bg-white/[0.06] border-white/12 text-slate-200 hover:bg-white/[0.12]"
                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
              )}
            >
              <RefreshCw className={cn("w-4 h-4", refreshing && "animate-spin")} aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>

          <form onSubmit={handleQuickSearchSubmit} className="flex items-center gap-2">
            <div className="relative flex-1 flex items-center">
              <Search className="absolute left-3.5 w-4 h-4 text-slate-400 pointer-events-none" aria-hidden="true" />
              <input
                type="text"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                aria-label="Search people, tags, Sparks, and communities globally"
                placeholder="Search any citizen globally, @handle, #hashtag, or topic..."
                className={cn(
                  "w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-2xl text-sm font-medium outline-none border transition-all",
                  isDark
                    ? "bg-white/[0.06] border-white/12 text-white placeholder-slate-400 focus:bg-white/[0.10] focus:border-arvdoul-purple"
                    : "bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400 focus:bg-white focus:border-arvdoul-purple"
                )}
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-4 rounded-2xl text-xs font-bold text-white whitespace-nowrap shrink-0 cursor-pointer shadow-md hover:brightness-105 transition-all"
              style={{ background: BRAND_GRADIENT, boxShadow: `0 8px 20px -6px ${brandRgba(0.45)}` }}
            >
              Search
            </button>
          </form>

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
                  onClick={() => setScope(tab.id)}
                  style={active ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.42)}` } : undefined}
                  className={cn(
                    "min-h-[44px] px-3.5 py-2 rounded-2xl border text-xs font-semibold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-all",
                    active
                      ? "text-white border-transparent"
                      : isDark
                        ? "bg-white/[0.05] border-white/10 text-slate-300 hover:bg-white/[0.10] hover:text-white"
                        : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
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
            {/* Global People & Rising Creators */}
            {showPeople && (
              <section aria-label="Citizens and Creators Worldwide">
                <SectionHeader
                  title="Citizens & Creators Worldwide"
                  subtitle="Connect across the global Arvdoul network"
                  icon={Users}
                  actionLabel="Find anyone"
                  onAction={() => navigate("/search")}
                  isDark={isDark}
                />

                {loading && people.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "p-4 animate-pulse h-[168px]")}>
                        <div className="flex items-center gap-3 mb-3">
                          <div className={cn("w-12 h-12 rounded-full", isDark ? "bg-white/10" : "bg-slate-200")} />
                          <div className="flex-1 space-y-2">
                            <div className={cn("h-3.5 w-24 rounded", isDark ? "bg-white/10" : "bg-slate-200")} />
                            <div className={cn("h-3 w-16 rounded", isDark ? "bg-white/5" : "bg-slate-100")} />
                          </div>
                        </div>
                        <div className={cn("h-10 w-full rounded-full mt-auto", isDark ? "bg-white/10" : "bg-slate-200")} />
                      </div>
                    ))}
                  </div>
                ) : people.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm font-medium", isDark ? "text-slate-400" : "text-slate-500")}>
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
                          role="button"
                          tabIndex={0}
                          onMouseEnter={() => prefetchRoute(`/profile/${pid}`)}
                          onTouchStart={() => prefetchRoute(`/profile/${pid}`)}
                          onClick={(e) => {
                            if (e.target instanceof Element && e.target.closest("button, a")) return;
                            navigate(`/profile/${pid}`);
                          }}
                          onKeyDown={(e) => {
                            if ((e.key === "Enter" || e.key === " ") && !(e.target instanceof Element && e.target.closest("button, a"))) {
                              e.preventDefault();
                              navigate(`/profile/${pid}`);
                            }
                          }}
                          className={cn(
                            glassCardClass,
                            "p-4 flex flex-col justify-between gap-3 cursor-pointer focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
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
                                <h3 className={cn("font-bold text-sm truncate", isDark ? "text-white" : "text-slate-900")}>
                                  {displayName}
                                </h3>
                                {isVerified && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-sky-400 shrink-0" aria-label="Verified" />
                                )}
                              </div>
                              <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                                {handle ? `@${handle}` : raw.creatorCategory || "Citizen"}
                              </p>
                              <div className={cn("flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px] mt-0.5 tabular-nums", isDark ? "text-slate-400" : "text-slate-500")}>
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
                            <p className={cn("text-xs line-clamp-2", isDark ? "text-slate-300/80" : "text-slate-600")}>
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
                                  ? isDark
                                    ? "bg-white/10 border border-white/15 text-white hover:bg-white/15"
                                    : "bg-slate-100 border border-slate-200 text-slate-900 hover:bg-slate-200"
                                  : "text-white hover:brightness-105"
                              )}
                              style={
                                state === "none" || state === "follow_back"
                                  ? { background: BRAND_GRADIENT, boxShadow: `0 6px 16px -6px ${brandRgba(0.4)}` }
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
                  isDark={isDark}
                />
                {loading && hashtags.length === 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[74px] animate-pulse")} />
                    ))}
                  </div>
                ) : hashtags.length === 0 ? (
                  <div className={cn(glassCardClass, "p-5 text-center")}>
                    <p className={cn("text-sm", isDark ? "text-slate-400" : "text-slate-500")}>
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
                                idx < 3 ? "text-arvdoul-purple dark:text-purple-300" : isDark ? "text-slate-500" : "text-slate-400"
                              )}
                            >
                              #{idx + 1}
                            </span>
                            <span className={cn("font-bold text-sm truncate", isDark ? "text-white" : "text-slate-900")}>
                              #{item.tag}
                            </span>
                          </div>
                          <p className={cn("text-xs mt-0.5 tabular-nums", isDark ? "text-slate-400" : "text-slate-500")}>
                            {formatCount(item.count)} posts
                          </p>
                        </div>
                        <Flame className={cn("w-4 h-4 shrink-0", idx < 3 ? "text-amber-500" : "text-slate-400/60")} aria-hidden="true" />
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
                  subtitle="Short vertical stories and creator reels"
                  icon={Sparkles}
                  actionLabel="Open Sparks"
                  onAction={() => navigate("/sparks")}
                  isDark={isDark}
                />
                {loading && sparks.length === 0 ? (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "aspect-[9/14] animate-pulse")} />
                    ))}
                  </div>
                ) : sparks.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", isDark ? "text-slate-400" : "text-slate-500")}>
                      No Sparks videos available right now.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {sparks.map((video) => {
                      const vid = video.id || video.videoId;
                      const thumb = formatVideoThumb(video);
                      const creatorName = video.creator?.displayName || video.authorName || "Creator";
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
                              <Play className="w-8 h-8 text-white/90" aria-hidden="true" />
                            </div>
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                          <div className="absolute top-2.5 right-2.5 w-8 h-8 rounded-full bg-black/50 text-white flex items-center justify-center">
                            <Play className="w-3.5 h-3.5 fill-white" aria-hidden="true" />
                          </div>
                          <div className="absolute bottom-0 inset-x-0 p-3 text-white">
                            <p className="text-xs font-bold line-clamp-2 leading-snug">
                              {video.title || video.caption || video.description || "Spark"}
                            </p>
                            <p className="text-[11px] text-white/75 truncate mt-1">
                              {creatorName}
                            </p>
                            <div className="flex items-center gap-2.5 text-[11px] text-white/80 mt-1 tabular-nums">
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
                  isDark={isDark}
                />
                {loading && communities.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[...Array(4)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[100px] animate-pulse")} />
                    ))}
                  </div>
                ) : communities.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", isDark ? "text-slate-400" : "text-slate-500")}>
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
                              className="w-14 h-14 rounded-2xl flex items-center justify-center text-white shrink-0 font-black text-lg"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              {(comm.name || "C").charAt(0).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <h3 className={cn("font-bold text-sm truncate", isDark ? "text-white" : "text-slate-900")}>
                              {comm.name || "Community"}
                            </h3>
                            {comm.description && (
                              <p className={cn("text-xs line-clamp-1 mt-0.5", isDark ? "text-slate-400" : "text-slate-500")}>
                                {comm.description}
                              </p>
                            )}
                            <p className={cn("text-[11px] mt-1 font-medium tabular-nums", isDark ? "text-slate-400" : "text-slate-500")}>
                              {formatCount(memberCount)} members{comm.category ? ` · ${comm.category}` : ""}
                            </p>
                          </div>
                          <ChevronRight className={cn("w-4 h-4 shrink-0", isDark ? "text-slate-500" : "text-slate-400")} aria-hidden="true" />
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
                  isDark={isDark}
                />
                {loading && events.length === 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[...Array(2)].map((_, i) => (
                      <div key={i} className={cn(glassCardClass, "h-[104px] animate-pulse")} />
                    ))}
                  </div>
                ) : events.length === 0 ? (
                  <div className={cn(glassCardClass, "p-6 text-center")}>
                    <p className={cn("text-sm", isDark ? "text-slate-400" : "text-slate-500")}>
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
                            className="w-14 h-14 rounded-2xl flex flex-col items-center justify-center text-white shrink-0 font-bold text-xs px-1 text-center"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            <Calendar className="w-4 h-4 mb-0.5" aria-hidden="true" />
                            <span className="text-[10px] leading-tight">{formatShortDate(ev.startDate)}</span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3 className={cn("font-bold text-sm truncate", isDark ? "text-white" : "text-slate-900")}>
                              {ev.title || "Community Event"}
                            </h3>
                            <p className={cn("text-xs truncate mt-0.5 inline-flex items-center gap-1 max-w-full", isDark ? "text-slate-400" : "text-slate-500")}>
                              <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                              <span className="truncate">{place}</span>
                            </p>
                            <p className={cn("text-[11px] mt-1 font-medium tabular-nums", isDark ? "text-slate-400" : "text-slate-500")}>
                              {formatCount(attendees)} going
                            </p>
                          </div>
                          <ChevronRight className={cn("w-4 h-4 shrink-0", isDark ? "text-slate-500" : "text-slate-400")} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {!loading && !hasAnyContent && (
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
