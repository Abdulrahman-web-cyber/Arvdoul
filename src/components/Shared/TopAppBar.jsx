// src/components/Shared/TopAppBar.jsx

import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { useSound } from "../../hooks/useSound.js";
import { useAnalytics } from "../../hooks/useAnalytics.js";
import { useTheme } from "../../context/ThemeContext";
import { cn } from "../../lib/utils.js";
import { Search, Menu, X, ChevronLeft, SlidersHorizontal, RefreshCw, Share2, MoreVertical, Phone, Video, Gift, Info, CheckCircle2, Calendar, Settings, WifiOff, Flame, LayoutGrid, Smartphone, Sparkles, Bookmark, Check, Eye, Bell } from "lucide-react";
import { resolveActorName } from "../../services/profileReadModel.js";
import { ArvdoulEmblem, ArvdoulWordmark } from "./ArvdoulLogo";
import { BRAND_GRADIENT, brandRgba, tokens } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { backgroundSyncService } from '../../services/BackgroundSyncService.js';
import { subscribeSyncStatus } from '../../offline/syncEngine.js';
import { prefetchRoute } from '../../utils/routePrefetcher.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/* ========================================================================== */
/* Animation & Tokens                                                         */
/* ========================================================================== */

const SPRING = {
  default: { type: "spring", damping: 26, stiffness: 340, mass: 0.8 },
  snappy: { type: "spring", damping: 20, stiffness: 420 },
};

const TOKENS = {
  dark: {
    bg: tokens.color.bg.dark,
    surface: tokens.color.surface.inputDark,
    glassBg: tokens.color.surface.overlayDark,
    border: tokens.color.surface.borderSubtleDark,
    textPrimary: tokens.color.text.primaryDark,
    textSecondary: tokens.color.text.secondaryDark,
    brandGradient:
      BRAND_GRADIENT,
    brandLine:
      `linear-gradient(90deg, ${tokens.color.brand.pink} 0%, ${tokens.color.brand.violet} 34%, ${tokens.color.brand.indigo} 66%, ${tokens.color.brand.cyan} 100%)`,
    shadow: tokens.shadow.md,
    iconPrimary: tokens.color.text.primaryDark,
    iconSecondary: tokens.color.text.secondaryDark,
    iconActive: tokens.color.text.primaryDark,
    iconBg: tokens.color.surface.hoverDark,
    iconBorder: tokens.color.surface.borderDark,
    iconRing: brandRgba(0.5),
  },
  light: {
    bg: tokens.color.bg.light,
    surface: tokens.color.surface.inputLight,
    glassBg: tokens.color.surface.overlayLight,
    border: tokens.color.surface.borderSubtleLight,
    textPrimary: tokens.color.text.primaryLight,
    textSecondary: tokens.color.text.secondaryLight,
    brandGradient:
      BRAND_GRADIENT,
    brandLine:
      `linear-gradient(90deg, ${tokens.color.brand.pink} 0%, ${tokens.color.brand.violet} 34%, ${tokens.color.brand.indigo} 66%, ${tokens.color.brand.cyan} 100%)`,
    shadow: tokens.shadow.sm,
    iconPrimary: tokens.color.text.primaryLight,
    iconSecondary: tokens.color.text.secondaryLight,
    iconActive: tokens.color.brand.violet,
    iconBg: tokens.color.surface.inputLight,
    iconBorder: tokens.color.surface.borderLight,
    iconRing: brandRgba(0.32),
  },
};

const ROUTES = {
  home: "/home",
  search: "/search",
  notifications: "/notifications",
  menu: "/menu", // ideally replaced by onOpenMenu prop
};

/* ========================================================================== */
/* Scroll State Hook – works with any scroll container                        */
/* ========================================================================== */

function useScrollState(scrollContainerRef, resetKey) {
  const [scrollState, setScrollState] = useState("expanded"); // 'expanded' | 'compact' | 'hidden'
  const lastScrollYRef = useRef(0);
  const frameRef = useRef(null);
  const directionRef = useRef(null);
  const accumulatedRef = useRef(0);

  useEffect(() => {
    setScrollState("expanded");
    accumulatedRef.current = 0;
    directionRef.current = null;
  }, [resetKey]);

  useEffect(() => {
    const container = scrollContainerRef?.current || window;
    if (!container) return;

    const getScrollY = () =>
      container === window ? window.scrollY : container.scrollTop;

    lastScrollYRef.current = getScrollY();

    const handleScroll = () => {
      if (frameRef.current) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        const currentY = getScrollY();
        const delta = currentY - lastScrollYRef.current;
        lastScrollYRef.current = currentY;

        if (currentY <= 4) {
          setScrollState("expanded");
          accumulatedRef.current = 0;
          directionRef.current = null;
          return;
        }

        if (Math.abs(delta) < 1) return;
        const newDirection = delta > 0 ? "down" : "up";

        if (directionRef.current !== newDirection) {
          directionRef.current = newDirection;
          accumulatedRef.current = 0;
        }

        accumulatedRef.current += Math.abs(delta);

        if (newDirection === "down") {
          if (accumulatedRef.current > 60) {
            setScrollState("hidden");
            accumulatedRef.current = 0;
          } else if (currentY > 40) {
            setScrollState("compact");
          }
        } else {
          setScrollState("compact");
          if (accumulatedRef.current > 30 || currentY < 80) {
            setScrollState("expanded");
            accumulatedRef.current = 0;
          }
        }
      });
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScroll);
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, [scrollContainerRef]);

  return scrollState;
}

/* ========================================================================== */
/* CircularButton – Glass‑Mounted Icon with explicit colors                   */
/* ========================================================================== */

const CircularButton = memo(
  ({ icon: Icon, onClick, label, theme = "dark", active = false, badge = 0, prefetchPath = null, solid = false }) => {
    const { playSound } = useSound();
    const reducedMotion = useReducedMotion();
    const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
    const effectiveReducedMotion = Boolean(reducedMotion || !motionEnabled);
    const isDark = theme === "dark" || theme === "midnight";
    const tokens = isDark ? TOKENS.dark : TOKENS.light;
    const useGlassButton = blurEnabled && !(solid && isDark);

    const handlePrefetch = useCallback(() => {
      if (prefetchPath) prefetchRoute(prefetchPath);
    }, [prefetchPath]);

    const handleClick = useCallback(
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        playSound?.("ui_click");
        onClick?.(e);
      },
      [onClick, playSound]
    );

    return (
      <motion.button
        type="button"
        onClick={handleClick}
        onPointerEnter={prefetchPath ? handlePrefetch : undefined}
        onTouchStart={prefetchPath ? handlePrefetch : undefined}
        onFocus={prefetchPath ? handlePrefetch : undefined}
        whileTap={effectiveReducedMotion ? undefined : { scale: 0.92 }}
        whileHover={effectiveReducedMotion ? undefined : { scale: 1.04 }}
        transition={SPRING.snappy}
        aria-label={label}
        className={cn(
          "relative flex items-center justify-center min-w-[44px] min-h-[44px] w-11 h-11 rounded-full shrink-0",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple/50"
        )}
        style={{
          background: active
            ? (solid && isDark ? "var(--arv-surface-secondary)" : brandRgba(isDark ? 0.25 : 0.15))
            : (useGlassButton ? tokens.iconBg : (isDark ? (solid ? "var(--arv-surface-raised)" : "var(--arv-surface-inset)") : "var(--arv-surface-raised)")),
          border: `1px solid ${active ? tokens.iconRing : tokens.iconBorder}`,
          boxShadow: isDark
            ? (solid ? "0 2px 8px rgba(2,4,18,0.35)" : "inset 0 1px 0 rgba(255,255,255,0.1), 0 2px 8px rgba(0,0,0,0.2)")
            : "inset 0 1px 0 rgba(255,255,255,0.8), 0 2px 8px rgba(0,0,0,0.05)",
          ...(useGlassButton
            ? {
                backdropFilter: "blur(var(--arv-glass-blur))",
                WebkitBackdropFilter: "blur(10px)",
              }
            : {}),
        }}
      >
        {Icon && (
          <Icon
            className="w-5 h-5 sm:w-5 sm:h-5"
            color={active ? tokens.iconActive : tokens.iconPrimary}
            strokeWidth={2}
          />
        )}

        {badge > 0 && (
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className={cn(
              "absolute -top-1 -right-1 flex items-center justify-center rounded-full text-onmedia font-bold",
              "bg-gradient-to-r from-[var(--arv-error)] to-[var(--arv-brand-violet)] shadow-md ring-2",
              isDark ? "ring-[var(--arv-canvas)]" : "ring-white",
              badge > 99
                ? "px-1.5 h-4 text-[9px]"
                : badge > 9
                ? "w-4 h-4 text-[10px]"
                : "w-3.5 h-3.5 text-[9px]"
            )}
          >
            {badge > 99 ? "99+" : badge}
          </motion.span>
        )}
      </motion.button>
    );
  }
);
CircularButton.displayName = "CircularButton";

/* ========================================================================== */
/* Brand Baseline                                                             */
/* ========================================================================== */

const BrandBaseline = memo(({ visible, gradient }) => {
  if (!visible) return null;
  return (
    <span
      className="mt-0.5 block h-[2px] w-6 rounded-full"
      style={{ background: gradient }}
    />
  );
});

/* ========================================================================== */
/* Main TopAppBar                                                             */
/* ========================================================================== */

export const TopAppBar = ({
  mode: propMode,
  title: propTitle,
  subtitle: propSubtitle,
  onBack,
  onAction, // generic action for contextual More / Publish / etc.
  onSearch,
  onOpenMenu, // better than hardcoded /menu
  showOfflineBanner = true,
  scrollContainerRef,
  contained = false,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { track } = useAnalytics();
  const reducedMotion = useReducedMotion();
  const { tier, blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const effectiveReducedMotion = Boolean(reducedMotion || !motionEnabled);

  const isDark = typeof ctxIsDark === "boolean"
    ? ctxIsDark
    : (rawTheme === "dark" || rawTheme === "midnight" || (rawTheme === "system" && (resolvedTheme === "dark" || resolvedTheme === "midnight")));
  const theme = isDark ? "dark" : "light";
  const tokens = isDark ? TOKENS.dark : TOKENS.light;

  const scrollState = useScrollState(scrollContainerRef, location.pathname);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [syncPendingCount, setSyncPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showReconnectedBanner, setShowReconnectedBanner] = useState(false);
  const prevOnlineBannerRef = useRef(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const reconnectedTimerRef = useRef(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [inboxHeaderState, setInboxHeaderState] = useState({ totalUnread: 0, activeCount: 0, loading: true });
  const [inboxSearchOpen, setInboxSearchOpen] = useState(false);
  const [inboxSearchQuery, setInboxSearchQuery] = useState("");
  const [storiesSearchOpen, setStoriesSearchOpen] = useState(false);
  const [storiesSearchQuery, setStoriesSearchQuery] = useState("");
  const [chatHeaderState, setChatHeaderState] = useState(null);
  const [notificationsHeaderState, setNotificationsHeaderState] = useState({
    hydrated: false,
    unreadCount: 0,
    pendingNetworkCount: 0,
    mainTab: "alerts",
    filterActive: false,
  });
  const [notificationsSearchOpen, setNotificationsSearchOpen] = useState(false);
  const [notificationsSearchQuery, setNotificationsSearchQuery] = useState("");
  const [networkHeaderState, setNetworkHeaderState] = useState(null);
  const [networkSearchOpen, setNetworkSearchOpen] = useState(false);
  const [networkSearchQuery, setNetworkSearchQuery] = useState("");
  const [sparksHeaderState, setSparksHeaderState] = useState({
    mode: "sparks",
    activeTab: "sparks",
    viewMode: "feed",
  });
  const [composerHeaderState, setComposerHeaderState] = useState(null);
  const [searchHeaderState, setSearchHeaderState] = useState({ filtersActive: false });
  const inboxSearchInputRef = useRef(null);
  const storiesSearchInputRef = useRef(null);
  const notificationsSearchInputRef = useRef(null);
  const networkSearchInputRef = useRef(null);

  useEffect(() => {
    const onInboxState = (e) => {
      if (e?.detail && typeof e.detail === "object") {
        setInboxHeaderState({
          totalUnread: Number(e.detail.totalUnread) || 0,
          activeCount: Number(e.detail.activeCount) || 0,
          loading: Boolean(e.detail.loading),
        });
      }
    };
    const onChatState = (e) => {
      if (e?.detail === null) {
        setChatHeaderState(null);
      } else if (e?.detail && typeof e.detail === "object") {
        setChatHeaderState(e.detail);
      }
    };
    const onNotificationsState = (e) => {
      if (e?.detail === null) {
        setNotificationsHeaderState({
          unreadCount: 0,
          pendingNetworkCount: 0,
          mainTab: "alerts",
          filterActive: false,
        });
      } else if (e?.detail && typeof e.detail === "object") {
        setNotificationsHeaderState({
          hydrated: Boolean(e.detail.unreadHydrated),
          unreadCount: Number(e.detail.unreadCount) || 0,
          pendingNetworkCount: Number(e.detail.pendingNetworkCount) || 0,
          mainTab: e.detail.mainTab || "alerts",
          filterActive: Boolean(e.detail.filterActive),
        });
      }
    };
    const onNetworkState = (e) => {
      if (e?.detail === null) {
        setNetworkHeaderState(null);
      } else if (e?.detail && typeof e.detail === "object") {
        setNetworkHeaderState(e.detail);
      }
    };
    const onFocusInboxSearch = () => {
      setInboxSearchOpen(true);
      requestAnimationFrame(() => inboxSearchInputRef.current?.focus?.());
    };
    const onSparksState = (e) => {
      if (e?.detail === null) {
        setSparksHeaderState({ mode: "sparks", activeTab: "sparks", viewMode: "feed" });
      } else if (e?.detail && typeof e.detail === "object") {
        setSparksHeaderState((prev) => ({
          mode: e.detail.mode || prev.mode || "sparks",
          activeTab: e.detail.activeTab || prev.activeTab || "sparks",
          viewMode: e.detail.viewMode || prev.viewMode || "feed",
        }));
      }
    };
    const onComposerState = (e) => {
      if (e?.detail === null) {
        setComposerHeaderState(null);
      } else if (e?.detail && typeof e.detail === "object") {
        setComposerHeaderState(e.detail);
      }
    };
    const onSearchState = (e) => {
      if (e?.detail === null) {
        setSearchHeaderState({ filtersActive: false });
      } else if (e?.detail && typeof e.detail === "object") {
        setSearchHeaderState({ filtersActive: Boolean(e.detail.filtersActive) });
      }
    };
    window.addEventListener("arvdoul:inbox_header_state", onInboxState);
    window.addEventListener("arvdoul:chat_header_state", onChatState);
    window.addEventListener("arvdoul:notifications_header_state", onNotificationsState);
    window.addEventListener("arvdoul:network_header_state", onNetworkState);
    window.addEventListener("arvdoul:focus_inbox_search", onFocusInboxSearch);
    window.addEventListener("arvdoul:sparks_header_state", onSparksState);
    window.addEventListener("arvdoul:composer_header_state", onComposerState);
    window.addEventListener("arvdoul:search_header_state", onSearchState);
    return () => {
      window.removeEventListener("arvdoul:inbox_header_state", onInboxState);
      window.removeEventListener("arvdoul:chat_header_state", onChatState);
      window.removeEventListener("arvdoul:notifications_header_state", onNotificationsState);
      window.removeEventListener("arvdoul:network_header_state", onNetworkState);
      window.removeEventListener("arvdoul:focus_inbox_search", onFocusInboxSearch);
      window.removeEventListener("arvdoul:sparks_header_state", onSparksState);
      window.removeEventListener("arvdoul:composer_header_state", onComposerState);
      window.removeEventListener("arvdoul:search_header_state", onSearchState);
    };
  }, []);

  // Sync search query with URL search param and external events
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const q = params.get("q") || "";
    setSearchQuery(q);

    const handleExternalQuery = (e) => {
      if (typeof e.detail === "string") {
        setSearchQuery(e.detail);
      }
    };
    window.addEventListener("arvdoul:set_search_query", handleExternalQuery);
    return () => {
      window.removeEventListener("arvdoul:set_search_query", handleExternalQuery);
    };
  }, [location.search]);

  // Unified responsive offline / sync / reconnected state inside TopAppBar
  useEffect(() => {
    const applySyncStatus = (status) => {
      if (!status) return;
      const nextOnline = status.isOnline !== false;
      setIsOnline(nextOnline);
      setSyncPendingCount(status.pendingCount || 0);
      setIsSyncing(Boolean(status.isSyncing));
      if (!prevOnlineBannerRef.current && nextOnline) {
        setShowReconnectedBanner(true);
        if (reconnectedTimerRef.current) clearTimeout(reconnectedTimerRef.current);
        reconnectedTimerRef.current = setTimeout(() => setShowReconnectedBanner(false), 3600);
      }
      prevOnlineBannerRef.current = nextOnline;
    };

    const unsubscribeSync = subscribeSyncStatus(applySyncStatus);

    const handleOnline = () => {
      setIsOnline(true);
      if (!prevOnlineBannerRef.current) {
        setShowReconnectedBanner(true);
        if (reconnectedTimerRef.current) clearTimeout(reconnectedTimerRef.current);
        reconnectedTimerRef.current = setTimeout(() => setShowReconnectedBanner(false), 3600);
      }
      prevOnlineBannerRef.current = true;
    };
    const handleOffline = () => {
      setIsOnline(false);
      setShowReconnectedBanner(false);
      if (reconnectedTimerRef.current) {
        clearTimeout(reconnectedTimerRef.current);
        reconnectedTimerRef.current = null;
      }
      prevOnlineBannerRef.current = false;
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      unsubscribeSync?.();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (reconnectedTimerRef.current) {
        clearTimeout(reconnectedTimerRef.current);
        reconnectedTimerRef.current = null;
      }
    };
  }, []);

  const handleTopBarSync = useCallback(async () => {
    if (!isOnline || isSyncing) return;
    setIsSyncing(true);
    try {
      await backgroundSyncService.triggerSync?.();
      setShowReconnectedBanner(true);
      if (reconnectedTimerRef.current) clearTimeout(reconnectedTimerRef.current);
      reconnectedTimerRef.current = setTimeout(() => setShowReconnectedBanner(false), 3600);
    } catch (error) { logIgnored('src/components/Shared/TopAppBar.jsx:491')(error);
      /* backgroundSyncService handles logging */
    } finally {
      setIsSyncing(false);
    }
  }, [isOnline, isSyncing]);

  // Determine mode
  const currentMode = useMemo(() => {
    if (propMode) return propMode;
    const path = location.pathname;
    if (path === "/" || path === "/home" || path === "") return "brand";
    if (path.startsWith("/search")) return "search";
    if (
      path === "/sparks" ||
      path === "/videos" ||
      path.startsWith("/videos/") ||
      path === "/reels" ||
      path.startsWith("/reels/")
    )
      return "sparks";
    if (
      path.startsWith("/stories") ||
      path.startsWith("/vibes") ||
      path.startsWith("/highlight/")
    )
      return "stories";
    if (
      path.startsWith("/create-post") ||
      path.startsWith("/edit/") ||
      path.startsWith("/create-story")
    )
      return "composer";
    if (path.startsWith("/post/") && !path.endsWith("/analytics"))
      return "detail";
    if (path === "/messages") return "messages_inbox";
    if (path.startsWith("/messages/") || path.startsWith("/chat/")) {
      const parts = path.split("/").filter(Boolean);
      if (parts.length === 2 && parts[1].toLowerCase() !== "new") {
        return "messages_chat";
      }
      return "contextual";
    }
    if (path === "/notifications" || path.startsWith("/notifications/") || path.startsWith("/alerts")) {
      return "notifications";
    }
    if (
      path === "/network" ||
      path.startsWith("/network/") ||
      path.includes("/connections") ||
      path.includes("/followers") ||
      path.includes("/following") ||
      path.includes("/friends")
    ) {
      return "network";
    }
    if (path === "/profile" || path === "/profile/me")
      return "profile_me";
    if (path.startsWith("/profile/") || path.startsWith("/user/")) {
      const parts = path.toLowerCase().split("/").filter(Boolean);
      const last = parts[parts.length - 1];
      if (['edit', 'analytics', 'highlights', 'followers', 'following', 'friends', 'connections', 'about', 'preview', 'wallet', 'progress', 'levels', 'roadmap', 'achievements', 'titles', 'passport', 'citizen', 'citizenship'].includes(last)) {
        return "contextual";
      }
      return "profile_visitor";
    }
    return "contextual";
  }, [location.pathname, propMode]);

  useEffect(() => {
    if (currentMode !== "messages_chat") {
      setChatHeaderState(null);
    }
    if (currentMode !== "messages_inbox") {
      setInboxSearchOpen(false);
      setInboxSearchQuery("");
    }
    if (currentMode !== "stories") {
      setStoriesSearchOpen(false);
      setStoriesSearchQuery("");
    }
    if (currentMode !== "notifications") {
      setNotificationsSearchOpen(false);
      setNotificationsSearchQuery("");
    }
    if (currentMode !== "network") {
      setNetworkSearchOpen(false);
      setNetworkSearchQuery("");
      setNetworkHeaderState(null);
    }
    if (currentMode !== "sparks") {
      setSparksHeaderState({ mode: "sparks", activeTab: "sparks", viewMode: "feed" });
    }
  }, [currentMode]);

  // Title
  const contextualTitle = useMemo(() => {
    if (propTitle) return propTitle;
    const path = location.pathname;
    if (path === "/home") return "Home";
    if (path.startsWith("/event")) return "Events";
    if (path === "/live") return "Live Broadcasts";
    if (path.startsWith("/videos")) return "Sparks";
    if (path.startsWith("/stories") || path.startsWith("/story/") || path.startsWith("/highlight/")) return "Vibes";
    if (path === "/profile" || path === "/profile/me") return "Profile";
    if (path.startsWith("/profile/edit")) return "Edit Profile";
    if (path.startsWith("/profile/analytics")) return "Creator Analytics";
    if (path.startsWith("/video-analytics")) return "Sparks Analytics";
    if (path.startsWith("/post/") && path.endsWith("/analytics")) return "Post Analytics";
    if (path.startsWith("/sparks/") || path.startsWith("/video/")) return "Spark";
    if (path.startsWith("/profile/highlights")) return "Highlights Studio";
    if (
      path.includes("/connections") ||
      path.includes("/followers") ||
      path.includes("/following") ||
      path.includes("/friends") ||
      path === "/network" ||
      path.startsWith("/network")
    ) {
      return "Citizen Network";
    }
    if (path.startsWith("/passport") || path.startsWith("/citizen") || path.startsWith("/citizenship")) return "Digital Passport";
    if (path.startsWith("/titles")) return "Civic Titles & Provenance";
    if (path.startsWith("/reputation")) return "Reputation & Standing";
    if (path.startsWith("/notifications")) return "Notifications";
    if (path.startsWith("/coins") || path.startsWith("/wallet")) return "Coins & Wallet";
    if (path.startsWith("/saved")) return "Saved Items";
    if (path.startsWith("/collections")) return "Collections";
    if (path.startsWith("/settings/data-usage")) return "Data Usage";
    if (path === "/offline") return "Connection & Sync";
    if (path === "/settings/blocked") return "Blocked & muted accounts";
    if (path.startsWith("/settings")) return "Settings";
    if (path.startsWith("/community/") && path.endsWith("/settings")) return "Community Settings";
    if (path.startsWith("/community")) return "Communities";
    if (path.startsWith("/rankings")) return "Rankings";
    if (path.startsWith("/badges")) return "Badges & Rewards";
    if (path.startsWith("/levels") || path.startsWith("/profile/levels") || path.startsWith("/roadmap")) return "Level & Citizenship";
    if (path.startsWith("/perks")) return "Perks & Rewards";
    if (path.startsWith("/progress")) return "Progression & Perks";
    if (path.startsWith("/achievements")) return "Achievements";
    if (path.startsWith("/creator/onboarding") || path.startsWith("/creator-onboarding")) return "Creator Accreditation";
    if (path.startsWith("/creator/dashboard")) return "Creator Studio";
    if (path.startsWith("/collaboration")) return "Collaboration Studio";
    if (path.startsWith("/create-post")) return composerHeaderState?.title || "Create Post";
    if (path.startsWith("/edit/")) return composerHeaderState?.title || "Edit Post";
    if (path.startsWith("/create-story")) return "Create Vibe";
    if (path.startsWith("/post/")) return "Post";
    if (path.startsWith("/gift/")) return "Send Gift";
    if (path.startsWith("/call/")) return "Call";
    if (path.startsWith("/live/")) return "Live Room";
    if (path.startsWith("/support")) return "Support";
    if (path.startsWith("/blocked")) return "Blocked Accounts";
    if (path.startsWith("/subscription")) return "Subscriptions & Perks";
    if (path.startsWith("/projects")) return "Creator Projects";
    if (path.startsWith("/creator-payout")) return "Creator Payouts";
    if (path.startsWith("/ai-studio")) return "Creator Co-Pilot";
    if (path.startsWith("/privacy-policy")) return "Privacy Policy";
    if (path.startsWith("/terms")) return "Terms of Service";
    if (path.startsWith("/video-editor")) return "Video Studio";
    if (path.startsWith("/audio-editor")) return "Audio Studio";
    if (path.startsWith("/thumbnail-designer")) return "Thumbnail Designer";
    if (path.startsWith("/ads/create")) return "Create Campaign";
    if (path.startsWith("/ads")) return "Advertising Center";
    if (path.startsWith("/marketplace") || path.startsWith("/store") || path.startsWith("/shop")) return "Marketplace";
    if (path.startsWith("/spaces")) return "Audio Spaces";
    if (path.startsWith("/sounds")) return "Sounds & Music";
    if (path.startsWith("/help")) return "Help Center";
    if (path.startsWith("/explore") || path.startsWith("/discover")) return "Explore";
    if (path.startsWith("/search")) return "Search";
    if (path === "/messages") return "Messages";
    if (path === "/messages/new") return "New Conversation";
    if (path.startsWith("/messages/") && path.endsWith("/info")) return "Group Info";
    if (path.startsWith("/messages/") && path.endsWith("/settings")) return "Conversation Settings";
    if (path.startsWith("/messages/")) return chatHeaderState?.title || "Chat";
    if (path.startsWith("/vibes")) return "Vibes";
    if (path.startsWith("/menu")) return "Menu";
    if (path.startsWith("/admin/users")) return "Admin - Users";
    if (path.startsWith("/admin/content")) return "Admin - Content";
    if (path.startsWith("/admin/moderation")) return "Admin - Moderation";
    if (path.startsWith("/admin/economy")) return "Admin - Economy";
    if (path.startsWith("/admin/audit-logs")) return "Admin - Audit Logs";
    if (path.startsWith("/admin/access")) return "Admin - Access Control";
    if (path.startsWith("/admin")) return "Admin Console";
    if (path.startsWith("/profile/") || path.startsWith("/user/")) {
      return "Profile";
    }
    return "Arvdoul";
  }, [location.pathname, propTitle, chatHeaderState?.title, composerHeaderState?.title]);

  const handleBack = useCallback(() => {
    if (onBack) {
      onBack();
    } else {
      track?.("top_nav_back_click");
      if (window.history.length > 2) navigate(-1);
      else navigate(ROUTES.home);
    }
  }, [onBack, navigate, track]);

  const inlineSearchActive =
    inboxSearchOpen || storiesSearchOpen || notificationsSearchOpen || networkSearchOpen;
  const isHidden = !contained && scrollState === "hidden" && !inlineSearchActive;
  const isCompact = scrollState !== "expanded" && !inlineSearchActive;
  const translateY = isHidden ? -100 : 0;
  const opacity = isHidden ? 0 : 1;

  return (
    <>
      <motion.header
        id="arvdoul-top-app-bar"
        data-material-tier={tier}
        initial={false}
        animate={{ y: translateY, opacity }}
        transition={
          effectiveReducedMotion
            ? { duration: 0 }
            : { type: "spring", stiffness: 300, damping: 30 }
        }
        className={cn(
          contained
            ? "relative z-40 shrink-0 w-full px-2.5 sm:px-6 pb-1 pointer-events-none"
            : "fixed top-0 left-0 right-0 z-40 px-3 sm:px-6 pointer-events-none"
        )}
        style={{
          paddingTop: "max(0.35rem, env(safe-area-inset-top))",
        }}
      >
        <div
          className={cn(
            "mx-auto flex flex-col items-center gap-1.5 pointer-events-auto",
            currentMode === "messages_inbox" || currentMode === "messages_chat" || currentMode === "stories" || currentMode === "sparks"
              ? "max-w-6xl"
              : currentMode === "profile_me" || currentMode === "profile_visitor"
                ? "max-w-[1040px]"
                : "max-w-4xl"
          )}
        >
          {/* Bar shell (solid midnight navy for dark composer, optical glass elsewhere) */}
          {(() => {
            const isSolidDarkComposer = currentMode === "composer" && isDark;
            const useGlassSurface = blurEnabled && !isSolidDarkComposer;
            return (
          <div
            data-material-tier={isSolidDarkComposer ? "solid" : tier}
            className={cn(
              "w-full rounded-[22px] sm:rounded-[24px] px-2.5 sm:px-5 transition-all duration-300 relative overflow-hidden border",
              isCompact ? "py-1.5 sm:py-2" : "py-2 sm:py-2.5"
            )}
            style={{
              background: useGlassSurface ? tokens.glassBg : (isDark ? "var(--arv-surface-inset)" : "var(--arv-surface-raised)"),
              borderColor: useGlassSurface ? tokens.border : (isDark ? "rgba(255,255,255,0.10)" : "rgba(20,18,46,0.10)"),
              boxShadow: tokens.shadow,
              ...(useGlassSurface
                ? {
                    backdropFilter: "blur(var(--arv-glass-blur)) saturate(var(--arv-glass-saturate))",
                    WebkitBackdropFilter: "blur(var(--arv-glass-blur)) saturate(var(--arv-glass-saturate))",
                  }
                : {}),
            }}
          >
            {/* Subtle glass edge specular highlight */}
            {useGlassSurface && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-6 top-0 h-px rounded-full"
                style={{
                  background: isDark
                    ? "linear-gradient(90deg,transparent,rgba(255,255,255,0.22),transparent)"
                    : "linear-gradient(90deg,transparent,rgba(255,255,255,0.85),transparent)",
                }}
              />
            )}

            {/* Content */}
            <div className="relative z-10">
              {currentMode === "brand" && (
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    aria-label="Arvdoul Home"
                    onClick={() => {
                      window.dispatchEvent(
                        new CustomEvent("arvdoul:scroll_top", { detail: { source: "top_app_bar" } })
                      );
                      if (scrollContainerRef?.current) {
                        scrollContainerRef.current.scrollTo({
                          top: 0,
                          behavior: "smooth",
                        });
                      } else {
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }
                      track?.("top_nav_home_click");
                    }}
                    className="flex items-center gap-3 cursor-pointer group select-none text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <div className="relative">
                      <ArvdoulEmblem
                        size={36}
                        theme={theme}
                        animate={true}
                        showPlate={false}
                        className="group-hover:scale-105 group-active:scale-95 transition-transform"
                      />
                      {!isOnline && (
                        <span
                          className={cn(
                            "absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[var(--arv-error)] ring-2",
                            isDark ? "ring-[var(--arv-canvas)]" : "ring-[var(--arv-canvas)]"
                          )}
                        />
                      )}
                    </div>
                    <div className="flex flex-col">
                      <div className="flex items-center gap-1.5">
                        <ArvdoulWordmark
                          variant="auto"
                          size="md"
                        />
                      </div>
                      <BrandBaseline visible={!isHidden} gradient={tokens.brandLine} />
                    </div>
                  </button>

                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={Search}
                      label="Search"
                      theme={theme}
                      prefetchPath={ROUTES.search}
                      onClick={() => {
                        if (onSearch) onSearch();
                        else navigate(ROUTES.search);
                      }}
                    />
                    <CircularButton
                      icon={Bell}
                      label="Notifications"
                      theme={theme}
                      prefetchPath={ROUTES.notifications}
                      onClick={() => navigate(ROUTES.notifications)}
                    />
                    <CircularButton
                      icon={Menu}
                      label="Menu"
                      theme={theme}
                      onClick={() => {
                        if (onOpenMenu) onOpenMenu();
                        else navigate(ROUTES.menu);
                      }}
                    />
                  </div>
                </div>
              )}

              {currentMode === "contextual" && (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Back"
                      theme={theme}
                      onClick={handleBack}
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <h2
                        className="text-base sm:text-lg font-bold truncate leading-tight"
                        style={{ color: tokens.textPrimary }}
                      >
                        {contextualTitle}
                      </h2>
                      {propSubtitle ? (
                        <span
                          className="text-xs truncate"
                          style={{ color: tokens.textSecondary }}
                        >
                          {propSubtitle}
                        </span>
                      ) : (location.pathname.includes("/connections") || location.pathname.includes("/followers") || location.pathname.includes("/following") || location.pathname.includes("/friends")) ? (
                        <span
                          className="text-[11px] font-mono truncate"
                          style={{ color: tokens.textSecondary }}
                        >
                          {location.pathname.includes("/followers") ? "Followers" : location.pathname.includes("/following") ? "Following" : location.pathname.includes("/friends") ? "Mutual Friends" : "Affiliations & Citizens"}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={Search}
                      label="Search"
                      theme={theme}
                      onClick={() => {
                        if (onSearch) onSearch();
                        else navigate(ROUTES.search);
                      }}
                    />
                    <CircularButton
                      icon={Menu}
                      label="Menu"
                      theme={theme}
                      onClick={() => {
                        if (onOpenMenu) onOpenMenu();
                        else navigate(ROUTES.menu);
                      }}
                    />
                  </div>
                </div>
              )}

              {currentMode === "notifications" && (
                notificationsSearchOpen ? (
                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Close notification search"
                      theme={theme}
                      onClick={() => {
                        setNotificationsSearchOpen(false);
                        setNotificationsSearchQuery("");
                        window.dispatchEvent(new CustomEvent("arvdoul:notifications_search_query", { detail: "" }));
                      }}
                    />
                    <div className="flex-1 relative flex items-center">
                      <Search
                        className="w-4 h-4 absolute left-3 pointer-events-none"
                        style={{ color: tokens.iconSecondary }}
                      />
                      <input
                        ref={notificationsSearchInputRef}
                        aria-label="Search notifications and network"
                        type="text"
                        value={notificationsSearchQuery}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNotificationsSearchQuery(val);
                          window.dispatchEvent(new CustomEvent("arvdoul:notifications_search_query", { detail: val }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setNotificationsSearchOpen(false);
                            setNotificationsSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:notifications_search_query", { detail: "" }));
                          }
                        }}
                        placeholder="Search notifications, people, gifts..."
                        autoFocus
                        className="w-full h-10 sm:h-11 rounded-full pl-9 pr-10 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        style={{
                          background: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                          color: tokens.textPrimary,
                        }}
                      />
                      {notificationsSearchQuery && (
                        <button
                          type="button"
                          aria-label="Clear notification search"
                          onClick={() => {
                            setNotificationsSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:notifications_search_query", { detail: "" }));
                            notificationsSearchInputRef.current?.focus?.();
                          }}
                          className="absolute right-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full opacity-75 hover:opacity-100 cursor-pointer"
                          style={{ color: tokens.iconSecondary }}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <CircularButton
                      icon={SlidersHorizontal}
                      label="Filter notifications"
                      theme={theme}
                      active={notificationsHeaderState.filterActive}
                      onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:notifications_toggle_filter", { detail: { source: "top_app_bar" } }))}
                    />
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <CircularButton
                        icon={ChevronLeft}
                        label="Back"
                        theme={theme}
                        onClick={handleBack}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <h2
                          className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                          style={{ color: tokens.textPrimary }}
                        >
                          Notifications
                        </h2>
                        <span
                          className="text-[11px] font-medium tabular-nums truncate"
                          style={{ color: tokens.textSecondary }}
                        >
                          {!notificationsHeaderState.hydrated
                            ? "Loading notifications…"
                            : notificationsHeaderState.mainTab === "network"
                              ? notificationsHeaderState.pendingNetworkCount > 0
                                ? `${notificationsHeaderState.pendingNetworkCount} pending request${notificationsHeaderState.pendingNetworkCount === 1 ? "" : "s"}`
                                : "Network & Friends"
                              : notificationsHeaderState.unreadCount > 0
                                ? `${notificationsHeaderState.unreadCount} unread`
                                : "All caught up"}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                      <CircularButton
                        icon={Search}
                        label="Search notifications"
                        theme={theme}
                        active={Boolean(notificationsSearchQuery)}
                        onClick={() => {
                          setNotificationsSearchOpen(true);
                          requestAnimationFrame(() => notificationsSearchInputRef.current?.focus?.());
                        }}
                      />
                      {/* The screen body repeats filter and mark-all, so the
                          phone header keeps only Search + Menu. This preserves
                          the full title instead of truncating it to one glyph. */}
                      <div className="hidden sm:block">
                        <CircularButton
                          icon={SlidersHorizontal}
                          label="Filter notifications"
                          theme={theme}
                          active={notificationsHeaderState.filterActive}
                          onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:notifications_toggle_filter", { detail: { source: "top_app_bar" } }))}
                        />
                      </div>
                      <div className="hidden sm:block">
                        <CircularButton
                          icon={CheckCircle2}
                          label="Mark all as read"
                          theme={theme}
                          onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:notifications_mark_all_read", { detail: { source: "top_app_bar" } }))}
                        />
                      </div>
                      <div className="hidden sm:block">
                        <CircularButton
                          icon={Settings}
                          label="Notification settings"
                          theme={theme}
                          prefetchPath="/settings"
                          onClick={() => navigate("/settings")}
                        />
                      </div>
                      <CircularButton
                        icon={Menu}
                        label="Menu"
                        theme={theme}
                        onClick={() => {
                          if (onOpenMenu) onOpenMenu();
                          else navigate(ROUTES.menu);
                        }}
                      />
                    </div>
                  </div>
                )
              )}

              {currentMode === "network" && (
                networkSearchOpen ? (
                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Close network search"
                      theme={theme}
                      onClick={() => {
                        setNetworkSearchOpen(false);
                        setNetworkSearchQuery("");
                        window.dispatchEvent(new CustomEvent("arvdoul:network_search_query", { detail: "" }));
                      }}
                    />
                    <div className="flex-1 relative flex items-center">
                      <Search
                        className="w-4 h-4 absolute left-3 pointer-events-none"
                        style={{ color: tokens.iconSecondary }}
                      />
                      <input
                        ref={networkSearchInputRef}
                        aria-label="Search connections by name or handle"
                        type="text"
                        value={networkSearchQuery}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNetworkSearchQuery(val);
                          window.dispatchEvent(new CustomEvent("arvdoul:network_search_query", { detail: val }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setNetworkSearchOpen(false);
                            setNetworkSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:network_search_query", { detail: "" }));
                          }
                        }}
                        placeholder="Search citizens by name or handle..."
                        autoFocus
                        className="w-full h-10 sm:h-11 rounded-full pl-9 pr-10 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        style={{
                          background: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                          color: tokens.textPrimary,
                        }}
                      />
                      {networkSearchQuery && (
                        <button
                          type="button"
                          aria-label="Clear network search"
                          onClick={() => {
                            setNetworkSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:network_search_query", { detail: "" }));
                            networkSearchInputRef.current?.focus?.();
                          }}
                          className="absolute right-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full opacity-75 hover:opacity-100 cursor-pointer"
                          style={{ color: tokens.iconSecondary }}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <CircularButton
                      icon={RefreshCw}
                      label="Refresh network"
                      theme={theme}
                      onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:network_refresh", { detail: { source: "top_app_bar" } }))}
                    />
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <CircularButton
                        icon={ChevronLeft}
                        label="Back"
                        theme={theme}
                        onClick={handleBack}
                      />
                      <div className="flex flex-col min-w-0">
                        <h2
                          className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                          style={{ color: tokens.textPrimary }}
                        >
                          {networkHeaderState?.title || "Citizen Network"}
                        </h2>
                        <span
                          className="text-[11px] font-medium tabular-nums truncate"
                          style={{ color: tokens.textSecondary }}
                        >
                          {networkHeaderState?.subtitle || (
                            location.pathname.includes("/followers")
                              ? "Followers"
                              : location.pathname.includes("/following")
                                ? "Following"
                                : location.pathname.includes("/friends")
                                  ? "Mutual Friends"
                                  : "Affiliations & Citizens"
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                      <CircularButton
                        icon={Search}
                        label="Search connections"
                        theme={theme}
                        active={Boolean(networkSearchQuery)}
                        onClick={() => {
                          setNetworkSearchOpen(true);
                          requestAnimationFrame(() => networkSearchInputRef.current?.focus?.());
                        }}
                      />
                      <CircularButton
                        icon={RefreshCw}
                        label="Refresh network"
                        theme={theme}
                        onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:network_refresh", { detail: { source: "top_app_bar" } }))}
                      />
                      <CircularButton
                        icon={Menu}
                        label="Menu"
                        theme={theme}
                        onClick={() => {
                          if (onOpenMenu) onOpenMenu();
                          else navigate(ROUTES.menu);
                        }}
                      />
                    </div>
                  </div>
                )
              )}

              {currentMode === "messages_inbox" && (
                inboxSearchOpen ? (
                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Close message search"
                      theme={theme}
                      onClick={() => {
                        setInboxSearchOpen(false);
                        setInboxSearchQuery("");
                        window.dispatchEvent(new CustomEvent("arvdoul:inbox_search_query", { detail: "" }));
                      }}
                    />
                    <div className="flex-1 relative flex items-center">
                      <Search
                        className="w-4 h-4 absolute left-3 pointer-events-none"
                        style={{ color: tokens.iconSecondary }}
                      />
                      <input
                        ref={inboxSearchInputRef}
                        aria-label="Search conversations"
                        type="text"
                        value={inboxSearchQuery}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInboxSearchQuery(val);
                          window.dispatchEvent(new CustomEvent("arvdoul:inbox_search_query", { detail: val }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setInboxSearchOpen(false);
                            setInboxSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:inbox_search_query", { detail: "" }));
                          }
                        }}
                        placeholder="Search conversations, people, groups..."
                        autoFocus
                        className="w-full h-10 sm:h-11 rounded-full pl-9 pr-10 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        style={{
                          background: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                          color: tokens.textPrimary,
                        }}
                      />
                      {inboxSearchQuery && (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => {
                            setInboxSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:inbox_search_query", { detail: "" }));
                            inboxSearchInputRef.current?.focus?.();
                          }}
                          className="absolute right-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full opacity-75 hover:opacity-100 cursor-pointer"
                          style={{ color: tokens.iconSecondary }}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex flex-col min-w-0">
                        <h2
                          className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                          style={{ color: tokens.textPrimary }}
                        >
                          Messages
                        </h2>
                        <span
                          className="text-[11px] font-medium tabular-nums truncate"
                          style={{ color: tokens.textSecondary }}
                        >
                          {inboxHeaderState.loading
                            ? "Loading conversations…"
                            : inboxHeaderState.totalUnread > 0
                              ? `${inboxHeaderState.totalUnread} unread`
                              : `${inboxHeaderState.activeCount} conversation${inboxHeaderState.activeCount === 1 ? "" : "s"}`}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <CircularButton
                        icon={Search}
                        label="Search messages"
                        theme={theme}
                        onClick={() => {
                          setInboxSearchOpen(true);
                          requestAnimationFrame(() => inboxSearchInputRef.current?.focus?.());
                        }}
                      />
                      <CircularButton
                        icon={Menu}
                        label="Menu"
                        theme={theme}
                        onClick={() => {
                          if (onOpenMenu) onOpenMenu();
                          else navigate(ROUTES.menu);
                        }}
                      />
                    </div>
                  </div>
                )
              )}

              {currentMode === "stories" && (
                storiesSearchOpen ? (
                  <div className="flex items-center gap-2">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Close Vibes search"
                      theme={theme}
                      onClick={() => {
                        setStoriesSearchOpen(false);
                        setStoriesSearchQuery("");
                        window.dispatchEvent(new CustomEvent("arvdoul:vibes_search_query", { detail: "" }));
                      }}
                    />
                    <div className="flex-1 relative flex items-center">
                      <Search
                        className="w-4 h-4 absolute left-3 pointer-events-none"
                        style={{ color: tokens.iconSecondary }}
                      />
                      <input
                        ref={storiesSearchInputRef}
                        aria-label="Search creators, vibes, or moments"
                        type="text"
                        value={storiesSearchQuery}
                        onChange={(e) => {
                          const val = e.target.value;
                          setStoriesSearchQuery(val);
                          window.dispatchEvent(new CustomEvent("arvdoul:vibes_search_query", { detail: val }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            setStoriesSearchOpen(false);
                            setStoriesSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:vibes_search_query", { detail: "" }));
                          }
                        }}
                        placeholder="Search creators, vibes, or moments..."
                        autoFocus
                        className="w-full h-10 sm:h-11 rounded-full pl-9 pr-10 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        style={{
                          background: tokens.surface,
                          border: `1px solid ${tokens.border}`,
                          color: tokens.textPrimary,
                        }}
                      />
                      {storiesSearchQuery && (
                        <button
                          type="button"
                          aria-label="Clear Vibes search"
                          onClick={() => {
                            setStoriesSearchQuery("");
                            window.dispatchEvent(new CustomEvent("arvdoul:vibes_search_query", { detail: "" }));
                            storiesSearchInputRef.current?.focus?.();
                          }}
                          className="absolute right-1 min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full opacity-75 hover:opacity-100 cursor-pointer"
                          style={{ color: tokens.iconSecondary }}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        window.scrollTo({ top: 0, behavior: "smooth" });
                        window.dispatchEvent(new CustomEvent("arvdoul:vibes_refresh", { detail: { source: "top_app_bar" } }));
                      }}
                      className="flex items-center gap-2.5 min-w-0 text-left focus:outline-none group"
                    >
                      <ArvdoulEmblem
                        size={32}
                        theme={theme}
                        animate={false}
                        showPlate={false}
                        className="group-hover:scale-105 transition-transform shrink-0"
                      />
                      <div className="flex flex-col min-w-0">
                        <h2
                          className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                          style={{ color: tokens.textPrimary }}
                        >
                          Vibes
                        </h2>
                        <BrandBaseline visible={!isHidden} gradient={tokens.brandLine} />
                      </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="hidden sm:block">
                        <CircularButton
                          icon={RefreshCw}
                          label="Refresh Vibes"
                          theme={theme}
                          onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:vibes_refresh", { detail: { source: "top_app_bar" } }))}
                        />
                      </div>
                      <CircularButton
                        icon={Search}
                        label="Search Vibes"
                        theme={theme}
                        onClick={() => {
                          setStoriesSearchOpen(true);
                          requestAnimationFrame(() => storiesSearchInputRef.current?.focus?.());
                        }}
                      />
                      <CircularButton
                        icon={Calendar}
                        label="Vibe memories archive"
                        theme={theme}
                        onClick={() => window.dispatchEvent(new CustomEvent("arvdoul:vibes_open_archive", { detail: { source: "top_app_bar" } }))}
                      />
                      <CircularButton
                        icon={Menu}
                        label="Menu"
                        theme={theme}
                        onClick={() => {
                          if (onOpenMenu) onOpenMenu();
                          else navigate(ROUTES.menu);
                        }}
                      />
                    </div>
                  </div>
                )
              )}

              {currentMode === "sparks" && (() => {
                const isReelsMode = sparksHeaderState.mode === "reels"
                  || location.pathname.startsWith("/reels")
                  || new URLSearchParams(location.search).get("view") === "reels";
                const activeChannel = sparksHeaderState.activeTab || (isReelsMode ? "for_you" : "sparks");
                const channels = isReelsMode
                  ? [
                      { id: "following", label: "Following" },
                      { id: "for_you", label: "For You" },
                    ]
                  : [
                      { id: "following", label: "Following" },
                      { id: "friends", label: "Friends" },
                      { id: "sparks", label: "Sparks", featured: true },
                      { id: "for_you", label: "For You" },
                      ...(activeChannel === "trending" ? [{ id: "trending", label: "Trending" }] : []),
                    ];

                const renderChannelNav = (idSuffix) => (
                  <nav
                    aria-label="Sparks feed channels"
                    className={cn(
                      "flex items-center gap-0.5 sm:gap-1 px-1 py-0.5 rounded-full border overflow-x-auto no-scrollbar min-w-0",
                      isDark
                        ? "bg-white/[0.06] border-white/10"
                        : "bg-[color-mix(in_srgb,var(--arv-surface-inset)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]"
                    )}
                  >
                    {channels.map((tab) => {
                      const isActive = activeChannel === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => {
                            setSparksHeaderState((prev) => ({ ...prev, activeTab: tab.id }));
                            window.dispatchEvent(
                              new CustomEvent("arvdoul:sparks_channel_change", {
                                detail: { channel: tab.id, mode: isReelsMode ? "reels" : "sparks" },
                              })
                            );
                          }}
                          className={cn(
                            "relative min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 text-xs font-extrabold tracking-wide whitespace-nowrap shrink-0 rounded-full flex items-center gap-1 transition-all cursor-pointer",
                            isActive
                              ? isDark ? "text-onmedia" : "text-arv-ink"
                              : isDark ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)]" : "text-arv-ink-secondary hover:text-arv-ink"
                          )}
                        >
                          {tab.featured && (
                            <Sparkles
                              className={cn(
                                "w-3.5 h-3.5",
                                isActive
                                  ? isDark ? "text-[var(--arv-warning)] fill-[var(--arv-warning)]" : "text-[var(--arv-warning)] fill-[var(--arv-warning)]"
                                  : "text-[var(--arv-warning)]"
                              )}
                              aria-hidden="true"
                            />
                          )}
                          <span>{tab.label}</span>
                          {isActive && (
                            <motion.span
                              layoutId={`topBarSparksTabIndicator-${idSuffix}`}
                              className="absolute bottom-0.5 left-2 right-2 h-0.5 rounded-full"
                              style={{
                                background: BRAND_GRADIENT,
                              }}
                              transition={{ type: "spring", stiffness: 450, damping: 32 }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </nav>
                );

                return (
                  <div className="flex flex-col gap-1.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      {/* Left: Emblem / Back + Title */}
                      <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                        {isReelsMode ? (
                          <CircularButton
                            icon={ChevronLeft}
                            label="Back"
                            theme={theme}
                            onClick={handleBack}
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            if (isReelsMode) {
                              navigate("/sparks");
                            } else {
                              window.scrollTo({ top: 0, behavior: "smooth" });
                            }
                          }}
                          aria-label={isReelsMode ? "Open Sparks" : "Arvdoul Sparks"}
                          className="flex items-center gap-2 text-left rounded-xl focus:outline-none group"
                        >
                          <ArvdoulEmblem
                            size={30}
                            theme={theme}
                            animate={false}
                            showPlate={false}
                            className="group-hover:scale-105 transition-transform shrink-0"
                          />
                          <div className="flex flex-col min-w-0">
                            <h2
                              className="text-sm sm:text-base font-black truncate leading-tight tracking-tight"
                              style={{ color: tokens.textPrimary }}
                            >
                              {isReelsMode ? "Sparks Player" : "Sparks"}
                            </h2>
                            <BrandBaseline visible={!isHidden} gradient={tokens.brandLine} />
                          </div>
                        </button>
                      </div>

                      {/* Center: Channel Switcher on sm+ */}
                      <div className="hidden sm:flex min-w-0">
                        {renderChannelNav("desktop")}
                      </div>

                      {/* Right: Actions */}
                      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                        {!isReelsMode ? (
                          <>
                            <CircularButton
                              icon={sparksHeaderState.viewMode === "feed" ? LayoutGrid : Smartphone}
                              label={sparksHeaderState.viewMode === "feed" ? "Switch to Grid view" : "Switch to Sparks feed"}
                              theme={theme}
                              active={sparksHeaderState.viewMode === "grid"}
                              onClick={() =>
                                window.dispatchEvent(
                                  new CustomEvent("arvdoul:sparks_toggle_view", {
                                    detail: { source: "top_app_bar" },
                                  })
                                )
                              }
                            />
                            <CircularButton
                              icon={Flame}
                              label="Open Sparks"
                              theme={theme}
                              prefetchPath="/sparks"
                              onClick={() => navigate("/sparks?view=reels")}
                            />
                          </>
                        ) : (
                          <CircularButton
                            icon={Sparkles}
                            label="Open Sparks Feed"
                            theme={theme}
                            prefetchPath="/sparks"
                            onClick={() => navigate("/sparks")}
                          />
                        )}
                        <CircularButton
                          icon={Search}
                          label="Search Sparks"
                          theme={theme}
                          prefetchPath="/search"
                          onClick={() => navigate("/search")}
                        />
                        <CircularButton
                          icon={Menu}
                          label="Menu"
                          theme={theme}
                          onClick={() => {
                            if (onOpenMenu) onOpenMenu();
                            else navigate(ROUTES.menu);
                          }}
                        />
                      </div>
                    </div>

                    {/* Mobile Channel Switcher */}
                    <div className="sm:hidden flex justify-center min-w-0">
                      {renderChannelNav("mobile")}
                    </div>
                  </div>
                );
              })()}

              {currentMode === "messages_chat" && (
                <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                  <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Back to messages"
                      theme={theme}
                      onClick={() => navigate("/messages")}
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (chatHeaderState?.hasVibe && chatHeaderState?.peerId) {
                          navigate("/vibes", { state: { vibeUserId: chatHeaderState.peerId } });
                        } else if (chatHeaderState?.isDirect && chatHeaderState?.peerId) {
                          navigate(`/profile/${chatHeaderState.peerId}`);
                        } else if (chatHeaderState?.conversationId) {
                          window.dispatchEvent(
                            new CustomEvent("arvdoul:chat_action", {
                              detail: { action: "open_info", conversationId: chatHeaderState.conversationId },
                            })
                          );
                        }
                      }}
                      aria-label={
                        chatHeaderState?.hasVibe
                          ? `View ${chatHeaderState.title || "user"}'s Vibe`
                          : chatHeaderState?.isDirect
                            ? `Open ${chatHeaderState.title || "user"}'s profile`
                            : "Open conversation details"
                      }
                      className={cn(
                        "relative shrink-0 rounded-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        chatHeaderState?.hasVibe && "p-[2px]"
                      )}
                      style={chatHeaderState?.hasVibe ? { background: BRAND_GRADIENT } : undefined}
                    >
                      {chatHeaderState?.avatar ? (
                        <LazyImage
                          src={chatHeaderState.avatar}
                          alt={chatHeaderState.title || "Conversation"}
                          className="w-8 h-8 sm:w-9 sm:h-9 rounded-full object-cover border border-white/10"
                        />
                      ) : (
                        <div
                          className="w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center text-onmedia text-xs font-bold shrink-0"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          {(chatHeaderState?.title || "C").charAt(0).toUpperCase()}
                        </div>
                      )}
                      {chatHeaderState?.isOnline && (
                        <span
                          className={cn(
                            "absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[var(--arv-success)] ring-2",
                            isDark ? "ring-[var(--arv-canvas)]" : "ring-white"
                          )}
                          aria-label="Online"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (chatHeaderState?.isDirect && chatHeaderState?.peerId) {
                          navigate(`/profile/${chatHeaderState.peerId}`);
                        } else if (chatHeaderState?.conversationId) {
                          window.dispatchEvent(
                            new CustomEvent("arvdoul:chat_action", {
                              detail: { action: "open_info", conversationId: chatHeaderState.conversationId },
                            })
                          );
                        }
                      }}
                      className="flex flex-col min-w-0 flex-1 text-left rounded-lg py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <span
                          className="text-[13px] sm:text-base font-bold truncate leading-tight"
                          style={{ color: tokens.textPrimary }}
                        >
                          {resolveActorName([chatHeaderState?.title, contextualTitle], chatHeaderState?.peerId || chatHeaderState?.conversationId)}
                        </span>
                        {chatHeaderState?.verified && (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                        )}
                        {chatHeaderState?.level ? (
                          <span className="hidden sm:inline text-[11px] font-semibold text-[var(--arv-brand-violet)] tabular-nums shrink-0">
                            · Lv.{chatHeaderState.level}
                          </span>
                        ) : null}
                      </div>
                      <span
                        className={cn(
                          "text-[11px] truncate leading-tight inline-flex items-center gap-1 min-w-0 max-w-full",
                          chatHeaderState?.isTyping
                            ? "text-[var(--arv-brand-violet)] font-semibold"
                            : chatHeaderState?.isOnline
                              ? "text-[var(--arv-success)] dark:text-[var(--arv-success)] font-medium"
                              : ""
                        )}
                        style={
                          chatHeaderState?.isTyping || chatHeaderState?.isOnline
                            ? undefined
                            : { color: tokens.textSecondary }
                        }
                      >
                        {chatHeaderState?.isOnline && !chatHeaderState?.isTyping && (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-[var(--arv-success)] shrink-0 animate-pulse"
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">
                          {chatHeaderState?.subtitle || (chatHeaderState?.isDirect ? "Direct message" : "Conversation")}
                        </span>
                      </span>
                    </button>
                  </div>

                  <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
                    {chatHeaderState?.conversationId && (
                      <>
                        <div className="[&>button]:w-9 [&>button]:h-9 sm:[&>button]:w-11 sm:[&>button]:h-11">
                          <CircularButton
                            icon={Phone}
                            label="Voice call"
                            theme={theme}
                            onClick={() => navigate(`/call/${chatHeaderState.conversationId}?type=audio`)}
                          />
                        </div>
                        <div className="[&>button]:w-9 [&>button]:h-9 sm:[&>button]:w-11 sm:[&>button]:h-11">
                          <CircularButton
                            icon={Video}
                            label="Video call"
                            theme={theme}
                            onClick={() => navigate(`/call/${chatHeaderState.conversationId}?type=video`)}
                          />
                        </div>
                        {chatHeaderState?.isDirect && chatHeaderState?.peerId && (
                          <div className="hidden sm:inline-flex">
                            <CircularButton
                              icon={Gift}
                              label="Send gift"
                              theme={theme}
                              onClick={() => navigate(`/gift/${chatHeaderState.peerId}`)}
                            />
                          </div>
                        )}
                        <div className="[&>button]:w-9 [&>button]:h-9 sm:[&>button]:w-11 sm:[&>button]:h-11">
                          <CircularButton
                            icon={Info}
                            label="Conversation details"
                            theme={theme}
                            onClick={() => {
                              window.dispatchEvent(
                                new CustomEvent("arvdoul:chat_action", {
                                  detail: { action: "open_info", conversationId: chatHeaderState.conversationId },
                                })
                              );
                            }}
                          />
                        </div>
                      </>
                    )}
                    <div className="hidden sm:block">
                      <CircularButton
                        icon={Menu}
                        label="Menu"
                        theme={theme}
                        onClick={() => {
                          if (onOpenMenu) onOpenMenu();
                          else navigate(ROUTES.menu);
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {currentMode === "profile_me" && (
                <div className="flex items-center justify-between gap-2 sm:gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (scrollContainerRef?.current) {
                        scrollContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
                      } else {
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }
                    }}
                    className="flex items-center gap-2 text-left select-none min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg px-1 py-0.5"
                  >
                    <h2
                      className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                      style={{ color: tokens.textPrimary }}
                    >
                      Profile
                    </h2>
                  </button>

                  <div className="flex items-center gap-1 sm:gap-1.5">
                    <CircularButton
                      icon={Eye}
                      label="Profile Views"
                      theme={theme}
                      onClick={() => {
                        const isOwnProfilePath = location.pathname === "/profile" || location.pathname === "/profile/me";
                        if (isOwnProfilePath) {
                          window.dispatchEvent(new CustomEvent("arvdoul:toggle_profile_views_banner", {
                            detail: { source: "top_app_bar" },
                          }));
                        } else {
                          navigate("/profile", { state: { showViewsBanner: true } });
                        }
                      }}
                    />
                    <CircularButton
                      icon={Search}
                      label="Search"
                      theme={theme}
                      onClick={() => {
                        if (onSearch) onSearch();
                        else navigate(ROUTES.search);
                      }}
                    />
                    <CircularButton
                      icon={Menu}
                      label="Menu"
                      theme={theme}
                      onClick={() => {
                        if (onOpenMenu) onOpenMenu();
                        else navigate(ROUTES.menu);
                      }}
                    />
                  </div>
                </div>
              )}

              {currentMode === "profile_visitor" && (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Back"
                      theme={theme}
                      onClick={handleBack}
                    />
                    <h2
                      className="text-base sm:text-lg font-black truncate leading-tight tracking-tight"
                      style={{ color: tokens.textPrimary }}
                    >
                      Profile
                    </h2>
                  </div>
                  <div className="flex items-center gap-1 sm:gap-1.5">
                    <CircularButton
                      icon={MoreVertical}
                      label="Profile Options"
                      theme={theme}
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent('arvdoul:open_profile_options'));
                      }}
                    />
                    <CircularButton
                      icon={Menu}
                      label="Menu"
                      theme={theme}
                      onClick={() => {
                        if (onOpenMenu) onOpenMenu();
                        else navigate(ROUTES.menu);
                      }}
                    />
                  </div>
                </div>
              )}

              {currentMode === "detail" && (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <CircularButton
                      icon={ChevronLeft}
                      label="Back"
                      theme={theme}
                      onClick={handleBack}
                    />
                    <div className="flex flex-col min-w-0">
                      <span
                        className="text-sm sm:text-base font-bold truncate leading-tight"
                        style={{ color: tokens.textPrimary }}
                      >
                        {contextualTitle}
                      </span>
                      <span
                        className="text-[11px] font-medium truncate"
                        style={{ color: tokens.textSecondary }}
                      >
                        {propSubtitle || "Details"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 sm:gap-1.5">
                    <CircularButton
                      icon={Share2}
                      label="Share"
                      theme={theme}
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent('arvdoul:share_detail', { detail: { source: "top_app_bar" } }));
                      }}
                    />
                    <CircularButton
                      icon={Menu}
                      label="Menu"
                      theme={theme}
                      onClick={() => {
                        if (onOpenMenu) onOpenMenu();
                        else navigate(ROUTES.menu);
                      }}
                    />
                  </div>
                </div>
              )}

              {currentMode === "search" && (
                <div className="flex items-center gap-2">
                  <CircularButton
                    icon={ChevronLeft}
                    label="Back"
                    theme={theme}
                    onClick={handleBack}
                  />
                  <div className="flex-1 relative flex items-center">
                    <Search
                      className="w-4 h-4 absolute left-3 pointer-events-none"
                      style={{ color: tokens.iconSecondary }}
                    />
                    <input
                      id="arvdoul-topbar-search-input"
                      aria-label="Search Arvdoul posts, creators, tags..."
                      aria-keyshortcuts="/"
                      type="text"
                      value={searchQuery}
                      onFocus={() => {
                        window.dispatchEvent(new CustomEvent("arvdoul:search_input_focus", { detail: { focused: true } }));
                      }}
                      onBlur={() => {
                        window.dispatchEvent(new CustomEvent("arvdoul:search_input_blur", { detail: { focused: false } }));
                      }}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSearchQuery(val);
                        onSearch?.(val);
                        window.dispatchEvent(new CustomEvent("arvdoul:search_query", { detail: val }));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          window.dispatchEvent(new CustomEvent("arvdoul:search_submit", { detail: searchQuery }));
                        } else if (e.key === "Escape") {
                          setSearchQuery("");
                          onSearch?.("");
                          window.dispatchEvent(new CustomEvent("arvdoul:search_query", { detail: "" }));
                        }
                      }}
                      placeholder="Search Arvdoul posts, creators, tags..."
                      autoFocus={false}
                      className="arv-field h-10 w-full py-1.5 pl-9 pr-10 text-sm sm:h-11"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => {
                          setSearchQuery("");
                          onSearch?.("");
                          window.dispatchEvent(new CustomEvent("arvdoul:search_query", { detail: "" }));
                        }}
                        className="absolute right-0 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple dark:hover:bg-white/10"
                        style={{ color: tokens.iconSecondary }}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <CircularButton
                    icon={SlidersHorizontal}
                    label="Filters"
                    theme={theme}
                    active={searchHeaderState.filtersActive}
                    onClick={() => {
                      if (onAction) onAction();
                      window.dispatchEvent(new CustomEvent("arvdoul:toggle_search_filters"));
                    }}
                  />
                </div>
              )}

              {currentMode === "composer" && (
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                    <CircularButton
                      icon={composerHeaderState?.step >= 2 ? ChevronLeft : X}
                      label={
                        composerHeaderState?.step === 3
                          ? "Back to compose"
                          : composerHeaderState?.step === 2
                          ? "Back to formats"
                          : "Close"
                      }
                      theme={theme}
                      solid={isDark}
                      onClick={() => {
                        if (onBack) {
                          onBack();
                        } else if (location.pathname.startsWith("/create-post") || location.pathname.startsWith("/edit/")) {
                          window.dispatchEvent(new CustomEvent("arvdoul:composer_back", { detail: { source: "top_app_bar" } }));
                        } else {
                          handleBack();
                        }
                      }}
                    />
                    <span
                      className="text-sm sm:text-base font-bold truncate"
                      style={{ color: tokens.textPrimary }}
                    >
                      {composerHeaderState?.title || contextualTitle}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {composerHeaderState && composerHeaderState.step >= 2 && !composerHeaderState.isEditing && (
                      <button
                        type="button"
                        aria-label="Save draft"
                        title="Save draft"
                        disabled={composerHeaderState.autoSaveStatus === "saving"}
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent("arvdoul:composer_save_draft", { detail: { source: "topbar" } }));
                        }}
                        className="min-h-[40px] min-w-[40px] px-2.5 sm:px-3 py-1.5 rounded-full border text-xs font-semibold flex items-center justify-center gap-1.5 transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                        style={{
                          background: isDark ? "var(--arv-surface-raised)" : tokens.iconBg,
                          borderColor: isDark ? "rgba(255,255,255,0.10)" : tokens.iconBorder,
                          color: tokens.textPrimary,
                        }}
                      >
                        {composerHeaderState.autoSaveStatus === "saving" ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : composerHeaderState.autoSaveStatus === "saved" ? (
                          <Check className="w-3.5 h-3.5 text-[var(--arv-success)]" />
                        ) : (
                          <Bookmark className="w-3.5 h-3.5" />
                        )}
                        <span className="hidden sm:inline">
                          {composerHeaderState.autoSaveStatus === "saving"
                            ? "Saving"
                            : composerHeaderState.autoSaveStatus === "saved"
                            ? "Saved"
                            : "Draft"}
                        </span>
                      </button>
                    )}
                    {composerHeaderState?.step === 2 && (
                      <button
                        type="button"
                        disabled={!composerHeaderState.canPublish || composerHeaderState.isPublishing}
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent("arvdoul:composer_next", { detail: { source: "topbar" } }));
                        }}
                        className="min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-full border text-xs font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 transition-all active:scale-95 disabled:opacity-45 disabled:pointer-events-none cursor-pointer"
                        style={{
                          background: isDark ? "var(--arv-surface-raised)" : tokens.iconBg,
                          borderColor: isDark ? "rgba(255,255,255,0.10)" : tokens.iconBorder,
                          color: tokens.textPrimary,
                        }}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>Options</span>
                      </button>
                    )}
                    {((!composerHeaderState || composerHeaderState.step === 2) || composerHeaderState?.step > 2) && (
                      <button
                        type="button"
                        disabled={Boolean(composerHeaderState && (!composerHeaderState.canPublish || composerHeaderState.isPublishing))}
                        onClick={() => {
                          if (onAction) onAction();
                          else window.dispatchEvent(new CustomEvent("arvdoul:composer_publish", { detail: { source: "topbar" } }));
                        }}
                        className="min-h-[40px] px-3.5 sm:px-4 py-1.5 rounded-full text-onmedia text-xs font-bold shadow-lg hover:brightness-110 active:scale-95 transition-all disabled:opacity-45 disabled:pointer-events-none cursor-pointer whitespace-nowrap shrink-0"
                        style={{ backgroundImage: tokens.brandGradient }}
                      >
                        {composerHeaderState?.isPublishing
                          ? "Publishing..."
                          : composerHeaderState?.isEditing
                          ? "Save"
                          : composerHeaderState?.scheduledTime
                          ? "Schedule"
                          : "Publish"}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
            );
          })()}

          <AnimatePresence>
            {showOfflineBanner && (!isOnline || syncPendingCount > 0 || showReconnectedBanner || isSyncing) && (
              <motion.div
                id="arvdoul-topbar-offline-banner"
                initial={{ opacity: 0, y: -8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.97 }}
                transition={{ duration: 0.2 }}
                className={cn(
                  "flex flex-wrap sm:flex-nowrap items-center justify-center gap-x-2 gap-y-1 px-3 sm:px-4 py-1.5 rounded-2xl sm:rounded-full text-[11px] sm:text-xs font-semibold shadow-lg border w-max max-w-full",
                  blurEnabled ? "backdrop-blur" : "",
                  !isOnline
                    ? (isDark ? "bg-[color-mix(in_srgb,var(--arv-error)_18%,var(--arv-surface-raised))] border-[color-mix(in_srgb,var(--arv-error)_45%,transparent)] text-[var(--arv-error)]" : "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]/95 border-[var(--arv-error)] text-[var(--arv-error)]")
                    : showReconnectedBanner
                      ? (isDark ? "bg-[color-mix(in_srgb,var(--arv-success)_18%,var(--arv-surface-raised))] border-[color-mix(in_srgb,var(--arv-success)_45%,transparent)] text-[var(--arv-success)]" : "bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)]/95 border-[var(--arv-success)] text-[var(--arv-success)]")
                      : (isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-[color-mix(in_srgb,var(--arv-info)_25%,transparent)] text-[var(--arv-info)]" : "bg-white/95 border-[var(--arv-info)] text-[var(--arv-info)]")
                )}
              >
                {!isOnline ? (
                  <>
                    <WifiOff className={cn("w-3.5 h-3.5 shrink-0", isDark ? "text-[var(--arv-error)]" : "text-[var(--arv-error)]")} />
                    <span className="truncate max-w-[70vw] sm:max-w-none">
                      {syncPendingCount > 0
                        ? `Offline Mode · ${syncPendingCount} change${syncPendingCount > 1 ? "s" : ""} queued`
                        : "Offline Mode · Viewing cached data"}
                    </span>
                  </>
                ) : showReconnectedBanner ? (
                  <>
                    <CheckCircle2 className={cn("w-3.5 h-3.5 shrink-0", isDark ? "text-[var(--arv-success)]" : "text-[var(--arv-success)]")} />
                    <span className="truncate max-w-[72vw] sm:max-w-none">
                      Back online · Synchronized
                    </span>
                  </>
                ) : (
                  <>
                    <RefreshCw className={cn("w-3.5 h-3.5 shrink-0", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]", isSyncing && "animate-spin")} />
                    <span className="truncate max-w-[56vw] sm:max-w-none">
                      {syncPendingCount} action{syncPendingCount > 1 ? "s" : ""} queued
                    </span>
                    <button
                      type="button"
                      onClick={handleTopBarSync}
                      disabled={isSyncing}
                      className={cn(
                        "min-h-[32px] px-3 py-1 rounded-full text-[11px] font-semibold transition shrink-0 cursor-pointer",
                        isDark
                          ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_45%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] text-onmedia"
                          : "bg-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)]"
                      )}
                    >
                      {isSyncing ? "Syncing..." : "Sync"}
                    </button>
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.header>

      {/* Spacer (only needed when fixed overlay mode is used outside MainLayout) */}
      {!contained && (
        <div
          aria-hidden="true"
          className="shrink-0"
          style={{
            height: "calc(72px + env(safe-area-inset-top))",
          }}
        />
      )}
    </>
  );
};

export default memo(TopAppBar);