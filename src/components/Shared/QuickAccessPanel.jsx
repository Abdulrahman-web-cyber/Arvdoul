import { logger as __log } from '../../utils/Logger.js';
import { useRef, useState, useCallback, useMemo, memo, useEffect, useContext } from "react";
import { toast } from "sonner";
import { useNavigate, useLocation } from "react-router-dom";
import { ChevronUp, ChevronDown, X, Camera, PenSquare, Settings, BookOpen, Grid3X3, Video, Bookmark, Users, User, Sparkles, Moon, Sun, Zap, Heart, TrendingUp, Crown, MessageCircle, Home, PlayCircle, UserPlus, BarChart3, DollarSign, Trophy, Search, LogOut, CheckCircle, Link, Lock, ShoppingBag, Target as TargetIcon, ArrowUpRight, BadgeCheck, Radio, Music } from "lucide-react";
import { motion, AnimatePresence, useMotionValue, useTransform } from "framer-motion";
import { useTheme } from "../../context/ThemeContext";
import { AuthContext } from "../../context/AuthContext";
import { useSound } from "../../hooks/useSound";
import { useAnalytics } from "../../hooks/useAnalytics";
import { cn } from "../../lib/utils";
import { BRAND_GRADIENT } from "../../design-system/tokens.js";
import { useAppStore } from "../../store/appStore";
import { FaCoins, FaCrown, FaStar, FaBullhorn } from "react-icons/fa";
import { MdAdsClick } from "react-icons/md";
import { getLevelInfo, getRankTitle, getLevelBandColor, LEVEL_GATES, formatCoinsAsUsd } from "../../services/levelSystemService";
import { getProfileUrl, copyToClipboard } from "../../utils/shareUtils";
import achievementService from "../../services/achievementService";
import { formatCount } from "../../lib/searchUtils";
import { getSafeAvatarUrl } from "../../utils/avatarUtils";
import { pickDisplayName } from "../../services/profileReadModel.js";
import { LazyImage } from '../../components/Shared/LazyImage';

// Monetization (withdrawals) gate — read from the shared level config so the
// panel can never advertise a different level than the server enforces.
const MONETIZATION_MIN_LEVEL = LEVEL_GATES.withdrawals;

// A missing/unknown level must never be silently treated as "Level 1" — it would
// either fabricate standing or wrongly lock a gate. Unknown levels count as 0.
const knownLevel = (level) => {
  const n = Number(level);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
// A count the profile does not carry is unknown, not zero. Rendering `0` here
// claimed "no videos / no saves / no collections / no likes" for a profile whose
// only real fields are postCount/followerCount/followingCount (see
// src/__tests__/noFabricatedData.test.js). `formatCount` (canonical, from
// searchUtils) renders the unknown as '—'.


const ANIMATION_CONFIG = {
  panelSpring: {
    type: "spring",
    damping: 30,
    stiffness: 380,
    mass: 0.75
  },
  staggerChildren: 0.03,
  delayChildren: 0.05
};

const STAT_COLOR_CLASSES = Object.freeze({
  blue: {
    bg: "bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)]",
    text: "text-[var(--arv-info)] dark:text-[var(--arv-info)]",
  },
  purple: {
    bg: "bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)]",
    text: "text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]",
  },
  green: {
    bg: "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]",
    text: "text-[var(--arv-success)] dark:text-[var(--arv-success)]",
  },
  yellow: {
    bg: "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]",
    text: "text-[var(--arv-warning)] dark:text-[var(--arv-warning)]",
  },
  red: {
    bg: "bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)]",
    text: "text-[var(--arv-error)] dark:text-[var(--arv-error)]",
  },
  amber: {
    bg: "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]",
    text: "text-[var(--arv-warning)] dark:text-[var(--arv-warning)]",
  },
  emerald: {
    bg: "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]",
    text: "text-[var(--arv-success)] dark:text-[var(--arv-success)]",
  },
});

// Level system configuration
// Color schemes
const getThemeColors = (theme) => ({
  panelBg: theme === "dark"
    ? "bg-gradient-to-b from-[var(--arv-bg-dark)] via-[var(--arv-bg-dark)] to-black backdrop-blur"
    : "bg-gradient-to-b from-white via-[var(--arv-surface-inset)] to-[var(--arv-surface-inset)] backdrop-blur",
  cardBg: theme === "dark"
    ? "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-bg-dark)_80%,transparent)] via-[color-mix(in_srgb,var(--arv-bg-dark)_60%,transparent)] to-[color-mix(in_srgb,var(--arv-bg-dark)_80%,transparent)]"
    : "bg-gradient-to-br from-white/80 via-[color-mix(in_srgb,var(--arv-surface-inset)_60%,transparent)] to-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)]",
  cardBorder: theme === "dark"
    ? "border border-[color-mix(in_srgb,var(--arv-border-strong)_20%,transparent)]"
    : "border border-[color-mix(in_srgb,var(--arv-border-subtle)_20%,transparent)]",
  text: theme === "dark"
    ? "text-onmedia"
    : "text-arv-ink",
  subtext: theme === "dark"
    ? "text-arv-ink-muted"
    : "text-arv-ink-secondary",
  accent: theme === "dark"
    ? "text-[var(--arv-brand-violet)]"
    : "text-[var(--arv-brand-violet)]",
  success: theme === "dark"
    ? "text-[var(--arv-success)]"
    : "text-[var(--arv-success)]",
  warning: theme === "dark"
    ? "text-[var(--arv-warning)]"
    : "text-[var(--arv-warning)]",
  error: theme === "dark"
    ? "text-[var(--arv-error)]"
    : "text-[var(--arv-error)]",
  info: theme === "dark"
    ? "text-[var(--arv-info)]"
    : "text-[var(--arv-info)]",
  premium: theme === "dark"
    ? "text-[var(--arv-warning)]"
    : "text-[var(--arv-warning)]"
});

const Badge = memo(({ children, variant = "default", className, ...props }) => {
  const variants = {
    default: "bg-arv-surface-inset text-arv-ink dark:text-arv-ink",
    success: "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)]",
    warning: "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]",
    error: "bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]",
    info: "bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]",
    premium: "bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] via-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] to-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]",
    monetization: "bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] via-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] to-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]",
    level: "bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] via-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]",
    creator: "bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] via-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] to-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-violet)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]"
  };

  return (
    <span
      className={cn(
        "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium",
        variants[variant],
        className
      )}
      {...props}
    >
      {children}
    </span>
  );
});

const ProgressBar = memo(({ value, max = 100, label, showLabel = true, color = "blue", size = "md", showAnimation = true }) => {
  const percentage = Math.min(100, Math.max(0, (value / max) * 100));
  const sizes = {
    sm: "h-1.5",
    md: "h-2",
    lg: "h-3"
  };

  const colors = {
    blue: "bg-gradient-to-r from-[var(--arv-info)] to-[var(--arv-info)]",
    purple: "bg-arvdoul-gradient",
    green: "bg-gradient-to-r from-[var(--arv-success)] to-[var(--arv-success)]",
    yellow: "bg-gradient-to-r from-[var(--arv-warning)] to-[var(--arv-warning)]",
    red: "bg-gradient-to-r from-[var(--arv-error)] to-[var(--arv-brand-violet)]",
    emerald: "bg-gradient-to-r from-[var(--arv-success)] to-[var(--arv-success)]",
    amber: "bg-gradient-to-r from-[var(--arv-warning)] to-[var(--arv-warning)]"
  };

  return (
    <div className="space-y-1.5">
      {showLabel && (
        <div className="flex justify-between text-xs">
          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">{label}</span>
          <span className="font-medium">{value}/{max}</span>
        </div>
      )}
      <div className={cn("w-full bg-arv-surface-secondary dark:bg-[var(--arv-bg-dark-glass)] rounded-full overflow-hidden", sizes[size])}>
        {showAnimation ? (
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: `${percentage}%` }}
            transition={{ duration: 0.8, ease: "easeOut" }}
            className={cn("h-full rounded-full", colors[color])}
          />
        ) : (
          <div
            className={cn("h-full rounded-full", colors[color])}
            style={{ width: `${percentage}%` }}
          />
        )}
      </div>
    </div>
  );
});

const LevelBadge = memo(({ level, size = "md", showLevel = true }) => {
  const getBadgeColor = () => getLevelBandColor(level);

  const sizes = {
    sm: "w-6 h-6 text-xs",
    md: "w-8 h-8 text-sm",
    lg: "w-12 h-12 text-base",
    xl: "w-16 h-16 text-lg"
  };

  return (
    <div className={cn(
      "rounded-full flex items-center justify-center font-bold text-onmedia shadow-lg",
      sizes[size],
      "bg-gradient-to-br",
      getBadgeColor()
    )}>
      {showLevel ? level : <Crown className="w-1/2 h-1/2" />}
    </div>
  );
});

const QuickAccessPanel = memo(({ isPanelOpen, closePanel, navigateToWithLoading }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark, toggleTheme } = useTheme() || {};
  const isDark = typeof ctxIsDark === "boolean"
    ? ctxIsDark
    : (rawTheme === "dark" || rawTheme === "midnight" || (rawTheme === "system" && (resolvedTheme === "dark" || resolvedTheme === "midnight")));
  const theme = isDark ? "dark" : "light";
  const authCtx = useContext(AuthContext);
  const { track } = useAnalytics();
  // `userStats` / `monetization` were never slices on the store, so their
  // `= {}` defaults silently fabricated empty objects for every read. The
  // store is now read only for the real `currentUser` mirror.
  const { currentUser } = useAppStore();
  const { playSound } = useSound();

  // State management
  const [panelHeight, setPanelHeight] = useState("65vh");
  const [activeTab, setActiveTab] = useState("dashboard");
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [isFullScreen, setIsFullScreen] = useState(false);
  // Earned achievements come from the authoritative subcollection; the panel
  // renders the canonical catalog (ACHIEVEMENTS_CATALOG) merged with them, so
  // it can never drift from AchievementsScreen.
  const [earnedAchievements, setEarnedAchievements] = useState([]);

  // Refs
  const panelRef = useRef(null);
  const searchInputRef = useRef(null);
  const scrollContainerRef = useRef(null);

  // Theme colors
  const themeColors = useMemo(() => getThemeColors(theme), [theme]);

  // Panel drag functionality
  const y = useMotionValue(0);
  const opacity = useTransform(y, [0, 100], [1, 0]);

  // Navigation mapping
  const NAVIGATION_PATHS = useMemo(() => ({
    home: "/home",
    videos: "/videos",
    messages: "/messages",
    createPost: "/create-post",
    createStory: "/create-story",
    network: "/network",
    coins: "/coins",
    notifications: "/notifications",
    profile: "/profile",
    settings: "/settings",
    search: "/search",
    saved: "/saved",
    collections: "/collections",
    live: "/live",
    editProfile: "/profile/edit",
    // Revenue/payout entry points all land on the one real payout screen; the
    // previous /monetization, /earnings, /ads and /sponsored paths had no route
    // and silently fell through to the 404 page.
    monetization: "/creator-payout",
    earnings: "/creator-payout",
    ads: "/ads",
    sponsored: "/creator-payout",
    levels: "/progress",
    achievements: "/achievements",
    analytics: "/analytics",
    aiStudio: "/ai-studio",
    spaces: "/spaces",
    sounds: "/sounds",
    marketplace: "/marketplace",
    polls: "/polls",
    videoEditor: "/video-editor"
  }), []);

  const levelSystem = useMemo(() => {
    // `experience` absent means standing is unknown — never render it as
    // Level 1 (the fabricated floor the guards ban elsewhere). The curve is
    // only consulted once a real XP value exists.
    const hasXp = currentUser?.experience != null;
    const currentXP = Number(currentUser?.experience) || 0;
    // The curve, rank bands and gates live in shared/levelConfig.cjs only.
    const info = hasXp ? getLevelInfo(currentXP) : null;
    const currentLevel = info?.level ?? null;

    return {
      hasXp,
      currentLevel,
      currentXP,
      xpForCurrentLevel: info?.currentLevelXp ?? null,
      xpForNextLevel: info?.nextLevelXp ?? null,
      xpNeededForNextLevel: info?.xpToNext ?? null,
      progressPercentage: info?.progress ?? 0,
      currentLevelName: hasXp ? getRankTitle(currentLevel) : null,
      nextLevelName: hasXp ? getRankTitle(currentLevel + 1) : null,
      isMaxLevel: info?.isMaxLevel ?? false
    };
  }, [currentUser?.experience]);

  const userStatistics = useMemo(() => {
    const stats = currentUser || {};

    return {
      level: [
        {
          label: "Level",
          value: levelSystem.hasXp ? levelSystem.currentLevel : "—",
          icon: FaCrown,
          color: "purple",
          change: levelSystem.currentLevelName || "",
          navigate: () => navigate(NAVIGATION_PATHS.levels)
        },
        {
          label: "XP",
          value: levelSystem.hasXp ? (levelSystem.currentXP?.toLocaleString() || "0") : "—",
          icon: FaStar,
          color: "yellow",
          change: levelSystem.hasXp ? `${levelSystem.progressPercentage.toFixed(1)}%` : "",
          navigate: () => navigate(NAVIGATION_PATHS.levels)
        },
        {
          label: "To Next",
          value: levelSystem.hasXp ? (levelSystem.xpNeededForNextLevel?.toLocaleString() || "0") : "—",
          icon: TargetIcon,
          color: "blue",
          change: levelSystem.hasXp ? `Lvl ${levelSystem.currentLevel + 1}` : "",
          navigate: () => navigate(NAVIGATION_PATHS.levels)
        },
        {
          label: "Rank",
          value: stats.rank ? `#${stats.rank}` : "N/A",
          icon: Trophy,
          color: "emerald",
          change: stats.percentile ? `Top ${stats.percentile}%` : "",
          navigate: () => navigate("/rankings")
        }
      ],
      content: [
        {
          label: "Posts",
          value: formatCount(stats.postCount),
          icon: Grid3X3,
          color: "blue",
          change: stats.postsToday ? `+${stats.postsToday}` : "",
          navigate: () => navigate("/profile?tab=posts")
        },
        {
          label: "Videos",
          value: formatCount(stats.videoCount),
          icon: Video,
          color: "purple",
          change: stats.videosToday ? `+${stats.videosToday}` : "",
          navigate: () => navigate(NAVIGATION_PATHS.videos)
        },
        {
          label: "Saved",
          value: formatCount(stats.savedCount),
          icon: Bookmark,
          color: "green",
          change: stats.savedToday ? `+${stats.savedToday}` : "",
          navigate: () => navigate(NAVIGATION_PATHS.saved)
        },
        {
          label: "Collections",
          value: formatCount(stats.collectionCount),
          icon: BookOpen,
          color: "yellow",
          change: stats.collectionsToday ? `+${stats.collectionsToday}` : "",
          navigate: () => navigate(NAVIGATION_PATHS.collections)
        }
      ],
      social: [
        {
          label: "Followers",
          value: formatCount(stats.followerCount),
          icon: Users,
          color: "purple",
          change: stats.followersToday ? `+${stats.followersToday}` : "",
          navigate: () => navigate("/followers")
        },
        {
          label: "Following",
          value: formatCount(stats.followingCount),
          icon: UserPlus,
          color: "blue",
          change: stats.followingToday ? `+${stats.followingToday}` : "",
          navigate: () => navigate("/following")
        },
        {
          label: "Likes",
          value: formatCount(stats.likeCount),
          icon: Heart,
          color: "red",
          change: stats.likesToday ? `+${stats.likesToday}` : "",
          navigate: () => navigate("/analytics")
        },
        {
          label: "Comments",
          value: formatCount(stats.commentCount),
          icon: MessageCircle,
          color: "green",
          change: stats.commentsToday ? `+${stats.commentsToday}` : "",
          navigate: () => navigate("/analytics")
        }
      ]
    };
  }, [currentUser, levelSystem, navigate, NAVIGATION_PATHS]);

  const monetizationStats = useMemo(() => {
    const userStats = currentUser || {};
    // The `monetization` store slice never existed, so every tile here read
    // `undefined` and rendered a fabricated "$0.00". Coins and lifetime
    // earnings now come from the mirrored profile; revenue sources the app has
    // no data for render as unavailable rather than invented zeroes.
    const lifetimeUsd = userStats.totalEarned != null ? formatCoinsAsUsd(userStats.totalEarned) : null;

    return [
      {
        label: "Coins",
        value: userStats.coins != null ? userStats.coins.toLocaleString() : "—",
        icon: FaCoins,
        color: "amber",
        change: "",
        navigate: () => navigate(NAVIGATION_PATHS.coins)
      },
      {
        label: "Earnings",
        value: lifetimeUsd ?? "—",
        icon: DollarSign,
        color: "emerald",
        change: "",
        navigate: () => navigate(NAVIGATION_PATHS.earnings)
      },
      {
        label: "Ad Revenue",
        value: "—",
        icon: MdAdsClick,
        color: "blue",
        change: "",
        navigate: () => navigate(NAVIGATION_PATHS.ads)
      },
      {
        label: "Sponsored",
        value: "—",
        icon: FaBullhorn,
        color: "purple",
        change: "",
        navigate: () => navigate(NAVIGATION_PATHS.sponsored)
      }
    ];
  }, [currentUser, navigate, NAVIGATION_PATHS]);

  const achievements = useMemo(() => {
    const stats = currentUser || {};
    // Reuse the canonical catalog + enrichment; never re-declare achievements,
    // points or criteria locally (that duplicated AchievementsScreen and let the
    // two surfaces disagree).
    return achievementService.enrichAchievements(earnedAchievements, {
      level: stats.level,
      activeStreak: stats.activeStreak,
      postsCount: stats.postCount,
      likesCount: stats.likeCount,
      commentsCount: stats.commentCount,
      friendsCount: stats.friendsCount,
    });
  }, [earnedAchievements, currentUser]);

  useEffect(() => {
    const uid = currentUser?.uid;
    if (!uid) {
      setEarnedAchievements([]);
      return;
    }
    let cancelled = false;
    achievementService.getUserAchievements(uid)
      .then((items) => { if (!cancelled) setEarnedAchievements(Array.isArray(items) ? items : []); })
      .catch(() => { if (!cancelled) setEarnedAchievements([]); });
    return () => { cancelled = true; };
  }, [currentUser?.uid]);

  const quickActions = useMemo(() => {
    const isCreator = currentUser?.isCreator || false;
    const isSignedIn = Boolean(currentUser?.uid || currentUser?.id);
    const resolvedLvl = knownLevel(currentUser?.level);
    const canMonetize = isCreator || (isSignedIn && (resolvedLvl == null || resolvedLvl >= MONETIZATION_MIN_LEVEL));
    const canGoLive = isCreator || isSignedIn;

    return {
      create: [
        {
          label: "Create Post",
          icon: PenSquare,
          action: () => navigateToWithLoading(NAVIGATION_PATHS.createPost),
          color: "from-[var(--arv-info)] to-[var(--arv-info)]",
          description: "Share your thoughts",
          shortcut: "P",
          xpReward: 10
        },
        {
          label: "Create Vibe",
          icon: Camera,
          action: () => navigateToWithLoading(NAVIGATION_PATHS.createStory),
          color: "from-arvdoul-purple to-arvdoul-blue",
          description: "24-hour content",
          shortcut: "S",
          sparkling: true,
          xpReward: 15
        },
        ...(canGoLive ? [{
          label: "Go Live",
          icon: Video,
          action: () => navigateToWithLoading(NAVIGATION_PATHS.live),
          color: "from-[var(--arv-error)] to-[var(--arv-error)]",
          description: "Live streaming",
          shortcut: "L",
          premium: true,
          xpReward: 50
        }] : []),
        {
          label: "Create Poll",
          icon: BarChart3,
          action: () => {
            track("Create_Poll_Click");
            navigate("/create-post?type=poll");
          },
          color: "from-[var(--arv-success)] to-[var(--arv-success)]",
          description: "Ask your audience",
          shortcut: "O",
          xpReward: 20
        }
      ],
      monetization: [
        {
          label: "Coins",
          icon: FaCoins,
          action: () => navigate(NAVIGATION_PATHS.coins),
          color: "from-[var(--arv-warning)] to-[var(--arv-warning)]",
          description: "Earn & spend",
          disabled: !canMonetize,
          disabledText: `Unlock at Level ${MONETIZATION_MIN_LEVEL}`
        },
        {
          label: "Earnings",
          icon: DollarSign,
          action: () => navigate(NAVIGATION_PATHS.earnings),
          color: "from-[var(--arv-success)] to-[var(--arv-success)]",
          description: "View income",
          disabled: !canMonetize,
          disabledText: `Unlock at Level ${MONETIZATION_MIN_LEVEL}`
        },
        {
          label: "Ads",
          icon: MdAdsClick,
          action: () => navigate(NAVIGATION_PATHS.ads),
          color: "from-[var(--arv-info)] to-[var(--arv-info)]",
          description: "Ad revenue",
          disabled: !canMonetize,
          disabledText: `Unlock at Level ${MONETIZATION_MIN_LEVEL}`
        },
        {
          label: "Sponsored",
          icon: FaBullhorn,
          action: () => navigate(NAVIGATION_PATHS.sponsored),
          color: "from-arvdoul-purple to-arvdoul-blue",
          description: "Brand deals",
          disabled: !canMonetize,
          disabledText: `Unlock at Level ${MONETIZATION_MIN_LEVEL}`
        }
      ],
      navigate: [
        {
          label: "Home",
          icon: Home,
          action: () => navigate(NAVIGATION_PATHS.home),
          color: "from-[var(--arv-bg-dark)] to-[var(--arv-bg-dark)]"
        },
        {
          label: "Videos",
          icon: PlayCircle,
          action: () => navigate(NAVIGATION_PATHS.videos),
          color: "from-arvdoul-purple to-arvdoul-indigo"
        },
        {
          label: "Messages",
          icon: MessageCircle,
          action: () => navigate(NAVIGATION_PATHS.messages),
          color: "from-[var(--arv-info)] to-[var(--arv-info)]"
        },
        {
          label: "Network",
          icon: UserPlus,
          action: () => navigate(NAVIGATION_PATHS.network),
          color: "from-[var(--arv-success)] to-[var(--arv-success)]"
        }
      ],
      creatorSuite: [
        {
          label: "AI Studio Pro",
          icon: Sparkles,
          action: () => navigate(NAVIGATION_PATHS.aiStudio),
          color: "from-arvdoul-purple to-arvdoul-blue",
          description: "Viral hooks & AI scriptwriter",
          badge: "AI Pro",
          sparkling: true
        },
        {
          label: "Audio Spaces",
          icon: Radio,
          action: () => navigate(NAVIGATION_PATHS.spaces),
          color: "from-[var(--arv-error)] via-[var(--arv-error)] to-[var(--arv-warning)]",
          description: "Live voice stage & coin tips",
          badge: "Live"
        },
        {
          label: "Trending Sounds",
          icon: Music,
          action: () => navigate(NAVIGATION_PATHS.sounds),
          color: "from-[var(--arv-brand-violet)] via-[var(--arv-error)] to-[var(--arv-brand-violet)]",
          description: "Viral waveforms & stem library",
          badge: "Hot"
        },
        {
          label: "Creator Store",
          icon: ShoppingBag,
          action: () => navigate(NAVIGATION_PATHS.marketplace),
          color: "from-[var(--arv-success)] via-[var(--arv-success)] to-[var(--arv-success)]",
          description: "Sell presets, LUTs & merch",
          badge: "0% Fee"
        },
        {
          label: "Polls",
          icon: BarChart3,
          action: () => navigate(NAVIGATION_PATHS.polls),
          color: "from-[var(--arv-info)] via-[var(--arv-info)] to-[var(--arv-info)]",
          description: "Vote on community polls"
        },
        {
          label: "Video Studio",
          icon: Video,
          action: () => navigate(NAVIGATION_PATHS.videoEditor),
          color: "from-[var(--arv-warning)] via-[var(--arv-warning)] to-[var(--arv-error)]",
          description: "Multi-track 4K timeline editor",
          badge: "Pro"
        }
      ]
    };
  }, [navigateToWithLoading, navigate, track, currentUser, NAVIGATION_PATHS]);

  useEffect(() => {
    if (isPanelOpen) {
      playSound("panel_open");
      track("QuickAccessPanel_Opened", {
        location: location.pathname,
        time: new Date().toISOString()
      });

      // Auto-focus search on open
      setTimeout(() => {
        if (searchInputRef.current) {
          searchInputRef.current.focus();
        }
      }, 300);
    }
  }, [isPanelOpen, playSound, track, location.pathname]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!isPanelOpen) return;

      // Close on Escape
      if (e.key === 'Escape') {
        closePanel();
      }

      // Quick shortcuts
      if (e.ctrlKey || e.metaKey) {
        switch(e.key.toLowerCase()) {
          case 'p':
            e.preventDefault();
            navigateToWithLoading(NAVIGATION_PATHS.createPost);
            break;
          case 's':
            e.preventDefault();
            navigateToWithLoading(NAVIGATION_PATHS.createStory);
            break;
          case 'h':
            e.preventDefault();
            navigate(NAVIGATION_PATHS.home);
            break;
          case 'c':
            e.preventDefault();
            navigate(NAVIGATION_PATHS.coins);
            break;
          case 'l':
            e.preventDefault();
            navigate(NAVIGATION_PATHS.levels);
            break;
        }
      }

      // Number shortcuts for tabs
      if (e.key >= '1' && e.key <= '4') {
        e.preventDefault();
        const tabs = ["dashboard", "actions", "monetization", "achievements"];
        setActiveTab(tabs[parseInt(e.key) - 1]);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPanelOpen, closePanel, navigateToWithLoading, navigate, NAVIGATION_PATHS]);

  const handlePanelDragEnd = useCallback((event, info) => {
    const velocity = info.velocity.y;
    const delta = info.offset.y;
    const threshold = window.innerHeight * 0.25;

    if (velocity > 500 || delta > threshold) {
      closePanel();
    } else if (velocity < -500 || delta < -threshold) {
      setIsFullScreen(true);
      setPanelHeight("85vh");
    } else {
      setIsFullScreen(false);
      setPanelHeight("65vh");
    }
  }, [closePanel]);

  const toggleFullScreen = useCallback(() => {
    setIsFullScreen(!isFullScreen);
    setPanelHeight(isFullScreen ? "65vh" : "85vh");
    playSound("toggle");
  }, [isFullScreen, playSound]);

  const handleSearch = useCallback((e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      track("QuickAccess_Search", { query: searchQuery });
      navigate(`/search?q=${encodeURIComponent(searchQuery)}`);
      closePanel();
    }
  }, [searchQuery, track, navigate, closePanel]);

  const handleQuickAction = useCallback((action) => {
    playSound("click_soft");
    action();
  }, [playSound]);

  const copyProfileLink = useCallback(async () => {
    // Share links must resolve the same handle as every other share entry point
    // (username first, then id), so go through the canonical helper rather than
    // rebuilding the URL from the username alone.
    if (!currentUser) return;
    try {
      await copyToClipboard(getProfileUrl(currentUser));
      track("Profile_Link_Copied");
      toast.success("Profile link copied!");
    } catch (err) {
      __log.error("Failed to copy:", err);
      toast.error("Could not copy link");
    }
  }, [currentUser, track]);

  const renderUserProfile = () => {
    // Canonical local avatar: a real photo, else the deterministic in-app SVG.
    // Never call an external avatar service — that would leak the user's
    // display name to a third party and bypass the shared fallback.
    const profilePicture = getSafeAvatarUrl(currentUser?.photoURL, currentUser?.displayName, currentUser?.uid);

    const handleImageError = (e) => {
      e.target.onerror = null;
      e.target.src = getSafeAvatarUrl(null, currentUser?.displayName, currentUser?.uid);
    };

    return (
      <motion.div
        className="relative"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
      >
        <div className={cn(
          "p-4 sm:p-6 rounded-3xl",
          themeColors.cardBg,
          themeColors.cardBorder,
          "shadow-2xl"
        )}>
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            {/* Profile Info */}
            <div className="flex items-start space-x-3 sm:space-x-4 flex-1 min-w-0">
              {/* Profile Avatar with Level Badge */}
              <div className="relative flex-shrink-0">
                {/* Level Badge */}
                <div className="absolute -top-2 -right-2 z-20">
                  <LevelBadge level={levelSystem.hasXp ? levelSystem.currentLevel : "—"} size="sm" />
                </div>

                {/* Profile Avatar */}
                <motion.div
                  whileHover={{ scale: 1.05 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={() => setShowProfileMenu(!showProfileMenu)}
                  className="relative cursor-pointer"
                >
                  <div className="relative w-16 h-16 sm:w-20 sm:h-20">
                    {/* Brand gradient ring */}
                    <div
                      className="absolute inset-0 rounded-full opacity-80"
                      style={{ background: BRAND_GRADIENT }}
                    />

                    {/* Profile image */}
                    <LazyImage
                      src={profilePicture}
                      alt={currentUser?.displayName || "Profile"}
                      className="w-14 h-14 sm:w-18 sm:h-18 rounded-full border-4 absolute top-1 left-1 sm:top-1.5 sm:left-1.5 object-cover z-10"
                      style={{
                        borderColor: theme === "dark"
                          ? "rgba(255, 255, 255, 0.2)"
                          : "rgba(255, 255, 255, 0.9)"
                      }}
                      onError={handleImageError}
                      loading="lazy"
                    />

                    {/* Online status */}
                    {currentUser?.isOnline && (
                      <div
                        className="absolute bottom-1 right-1 sm:bottom-2 sm:right-2 w-3 h-3 sm:w-4 sm:h-4 bg-[var(--arv-success)] rounded-full border-2 border-white z-20 shadow-sm"
                        aria-label="Online"
                      />
                    )}
                  </div>
                </motion.div>
              </div>

              {/* User Details */}
              <div className="flex-1 min-w-0">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-2 gap-1">
                  <div className="min-w-0">
                    {/* Display Name */}
                    <h3
                      className={cn(
                        "text-lg sm:text-xl font-bold truncate",
                        themeColors.text
                      )}
                    >
                      {pickDisplayName([currentUser?.displayName, currentUser?.username], { fallback: currentUser?.uid ? `user ${String(currentUser.uid).slice(0, 6)}` : '—' })}
                    </h3>

                    {/* Unique Username with Verification Badge */}
                    <div className="flex items-center gap-2 mt-1">
                      <p
                        className={cn(
                          "text-xs sm:text-sm truncate font-medium",
                          themeColors.subtext
                        )}
                      >
                        @{currentUser?.username || "username"}
                      </p>

                      {/* Verified Badge */}
                      {currentUser?.isVerified && (
                        <BadgeCheck className="w-4 h-4 text-[var(--arv-info)] dark:text-[var(--arv-info)]" />
                      )}
                    </div>
                  </div>

                  {/* Copy Profile Link Button */}
                  <button
                    onClick={copyProfileLink}
                    className="p-1.5 sm:p-2 rounded-full hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-colors flex-shrink-0 mt-2 sm:mt-0"
                    title="Copy profile link"
                    type="button"
                  >
                    <Link className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                </div>

                {/* Level Progress — unknown standing renders as unavailable,
                    never as a fabricated Level 1 / 0% bar. */}
                <div className="mb-3">
                  {levelSystem.hasXp ? (
                    <>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">
                          Level {levelSystem.currentLevel} → {levelSystem.currentLevel + 1}
                        </span>
                        <span className="font-medium">
                          {levelSystem.currentXP?.toLocaleString()} / {levelSystem.xpForNextLevel?.toLocaleString()} XP
                        </span>
                      </div>
                      <ProgressBar
                        value={levelSystem.currentXP}
                        max={levelSystem.xpForNextLevel}
                        color="purple"
                        size="sm"
                        showLabel={false}
                      />
                      <div className="flex justify-between text-xs mt-1">
                        <span className="text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] font-medium">
                          {levelSystem.currentLevelName}
                        </span>
                        <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">
                          {levelSystem.progressPercentage.toFixed(1)}%
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                      Level progress unavailable
                    </p>
                  )}
                </div>

                {/* User Badges & Coin Balance Hub */}
                <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] via-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] to-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]">
                  <button
                    type="button"
                    onClick={() => navigateToWithLoading(NAVIGATION_PATHS.coins)}
                    className="flex items-center gap-1.5 hover:opacity-80 transition-opacity"
                    aria-label="View Coins Treasury"
                  >
                    <FaCoins className="w-4 h-4 text-[var(--arv-warning)]" />
                    <span className="text-xs font-bold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] tabular-nums">
                      {currentUser?.coins != null ? `${currentUser.coins.toLocaleString()} Coins` : '— Coins'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateToWithLoading(NAVIGATION_PATHS.coins)}
                    className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-wider bg-[var(--arv-warning)] hover:bg-[var(--arv-warning)] text-onmedia transition-colors shadow-sm cursor-pointer"
                  >
                    + Top Up
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5 sm:gap-2 mt-2">
                  <Badge variant="level" className="text-xs tabular-nums">
                    <FaStar className="w-3 h-3 mr-1" />
                    {levelSystem.hasXp ? `Lvl ${levelSystem.currentLevel}` : 'Level —'}
                  </Badge>

                  {currentUser?.isCreator && (
                    <Badge variant="creator" className="text-xs">
                      <Crown className="w-3 h-3 mr-1" />
                      Creator
                    </Badge>
                  )}
                </div>

                {/* View Profile Button */}
                <motion.button
                  type="button"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: 0.3 }}
                  onClick={() => navigateToWithLoading(currentUser?.uid ? `/profile/${currentUser.uid}` : '/profile')}
                  className={cn(
                    "w-full mt-3 py-2 px-4 rounded-xl font-medium text-sm",
                    "bg-arvdoul-gradient",
                    "text-onmedia hover:opacity-90 transition-opacity",
                    "flex items-center justify-center gap-2"
                  )}
                >
                  View Profile
                </motion.button>

                {/* Bio - Show in fullscreen */}
                {isFullScreen && currentUser?.bio && (
                  <motion.p
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className={cn(
                      "text-xs sm:text-sm mt-3 line-clamp-3",
                      themeColors.subtext
                    )}
                  >
                    {currentUser.bio}
                  </motion.p>
                )}
              </div>
            </div>
          </div>

          {/* Level Stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3 mt-4">
            {userStatistics.level.map((stat, index) => (
              <motion.button
                key={stat.label}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: 0.2 + index * 0.1 }}
                onClick={stat.navigate}
                className={cn(
                  "text-center p-2 sm:p-3 rounded-xl",
                  "transition-all duration-200 hover:scale-105",
                  themeColors.cardBg,
                  themeColors.cardBorder
                )}
                type="button"
              >
                <div className={cn(
                  "text-lg sm:text-xl font-bold mb-1",
                  themeColors.text
                )}>
                  {stat.value}
                </div>
                <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  {stat.label}
                </div>
                {stat.change && (
                  <div className={cn(
                    "text-xs mt-1 truncate",
                    "text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]"
                  )}>
                    {stat.change}
                  </div>
                )}
              </motion.button>
            ))}
          </div>
        </div>

        {/* Profile Menu Dropdown */}
        <AnimatePresence>
          {showProfileMenu && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className={cn(
                "absolute right-0 top-full mt-2 w-48 sm:w-56 rounded-xl shadow-2xl z-50",
                theme === "dark"
                  ? "bg-[var(--arv-bg-dark-elevated)] border border-arv-line-strong"
                  : "bg-white border border-arv-line"
              )}
            >
              {[
                { label: "View Profile", icon: User, action: () => navigate(NAVIGATION_PATHS.profile) },
                { label: "Edit Profile", icon: PenSquare, action: () => navigate(NAVIGATION_PATHS.editProfile) },
                { separator: true },
                { label: "Level Progress", icon: TrendingUp, action: () => navigate(NAVIGATION_PATHS.levels) },
                { label: "Achievements", icon: Trophy, action: () => navigate(NAVIGATION_PATHS.achievements) },
                { separator: true },
                { label: "Settings", icon: Settings, action: () => navigate(NAVIGATION_PATHS.settings) },
                { label: "Payouts", icon: DollarSign, action: () => navigate(NAVIGATION_PATHS.monetization) },
                { separator: true },
                { label: "Sign Out", icon: LogOut, action: async () => { track("Sign_Out_Click"); closePanel?.(); await authCtx?.signOut?.(); }, danger: true }
              ].map((item, index) => (
                item.separator ? (
                  <div key={`sep-${index}`} className="border-t border-arv-line dark:border-arv-line my-1" />
                ) : (
                  <motion.button
                    key={item.label}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: index * 0.05 }}
                    onClick={() => {
                      item.action();
                      setShowProfileMenu(false);
                    }}
                    className={cn(
                      "w-full flex items-center gap-3 px-3 sm:px-4 py-2.5 sm:py-3 text-sm transition-colors",
                      item.danger
                        ? "text-[var(--arv-error)] dark:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]"
                        : theme === "dark"
                          ? "hover:bg-[var(--arv-bg-dark-glass)] text-arv-ink-muted"
                          : "hover:bg-[var(--arv-surface-hover)] text-arv-ink"
                    )}
                    type="button"
                  >
                    <item.icon className="w-4 h-4" />
                    {item.label}
                  </motion.button>
                )
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  };

  const renderSearchBar = () => (
    <motion.div
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      className="mb-4 sm:mb-6"
    >
      <form onSubmit={handleSearch} className="relative">
        <Search className="absolute left-3 sm:left-4 top-1/2 transform -translate-y-1/2 w-4 h-4 sm:w-5 sm:h-5 text-arv-ink-muted" />
        <input aria-label="Search features, navigate..."
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search features, navigate..."
          className={cn(
            "w-full pl-10 sm:pl-12 pr-10 sm:pr-12 py-2.5 sm:py-3 rounded-2xl",
            "text-sm placeholder:text-arv-ink-muted",
            "bg-[color-mix(in_srgb,var(--arv-surface-inset)_50%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-surface-raised)_50%,transparent)]",
            "border border-[color-mix(in_srgb,var(--arv-border-subtle)_50%,transparent)] dark:border-[color-mix(in_srgb,var(--arv-border-subtle)_50%,transparent)]",
            "focus:outline-none focus:ring-2",
            theme === "dark"
              ? "focus:ring-arvdoul-purple"
              : "focus:ring-arvdoul-purple"
          )}
        />
        {searchQuery && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearchQuery("")}
            className="absolute right-3 sm:right-4 top-1/2 transform -translate-y-1/2"
          >
            <X className="w-4 h-4 sm:w-4 sm:h-4 text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-arv-ink-muted" />
          </button>
        )}
      </form>
    </motion.div>
  );

  const renderDashboard = () => (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="space-y-4 sm:space-y-6"
    >
      {/* Content Stats */}
      <div>
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <h3 className={cn(
            "text-base sm:text-lg font-bold",
            themeColors.text
          )}>
            Content Statistics
          </h3>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:gap-4">
          {userStatistics.content.map((stat, index) => {
            const palette = STAT_COLOR_CLASSES[stat.color] || STAT_COLOR_CLASSES.blue;
            return (
              <motion.button
                key={stat.label}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: index * 0.1 }}
                onClick={stat.navigate}
                className={cn(
                  "p-3 sm:p-4 rounded-xl sm:rounded-2xl text-left",
                  themeColors.cardBg,
                  themeColors.cardBorder,
                  "transition-all duration-200 hover:scale-105"
                )}
                type="button"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className={cn("p-1.5 sm:p-2 rounded-lg", palette.bg)}>
                    <stat.icon className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                  </div>
                  {stat.change && (
                    <span className="text-xs font-semibold text-[var(--arv-success)] tabular-nums">
                      {stat.change}
                    </span>
                  )}
                </div>
                <div className={cn(
                  "text-lg sm:text-xl font-bold mb-1 truncate tabular-nums",
                  themeColors.text
                )}>
                  {stat.value}
                </div>
                <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  {stat.label}
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>

      {/* Social Stats */}
      <div>
        <h3 className={cn(
          "text-base sm:text-lg font-bold mb-3 sm:mb-4",
          themeColors.text
        )}>
          Social Engagement
        </h3>
        <div className="grid grid-cols-2 gap-2 sm:gap-4">
          {userStatistics.social.map((stat, index) => {
            const palette = STAT_COLOR_CLASSES[stat.color] || STAT_COLOR_CLASSES.purple;
            return (
              <motion.button
                key={stat.label}
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: index * 0.1 }}
                onClick={stat.navigate}
                className={cn(
                  "p-3 sm:p-4 rounded-xl sm:rounded-2xl text-left",
                  themeColors.cardBg,
                  themeColors.cardBorder,
                  "transition-all duration-200 hover:scale-105"
                )}
                type="button"
              >
                <div className="flex items-center justify-between mb-2">
                  <div className={cn("p-1.5 sm:p-2 rounded-lg", palette.bg)}>
                    <stat.icon className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                  </div>
                  {stat.change && (
                    <span className="text-xs font-semibold text-[var(--arv-success)] tabular-nums">
                      {stat.change}
                    </span>
                  )}
                </div>
                <div className={cn(
                  "text-lg sm:text-xl font-bold mb-1 truncate tabular-nums",
                  themeColors.text
                )}>
                  {stat.value}
                </div>
                <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                  {stat.label}
                </div>
              </motion.button>
            );
          })}
        </div>
      </div>
    </motion.div>
  );

  const renderMonetization = () => {
    const canMonetize = knownLevel(currentUser?.level) >= MONETIZATION_MIN_LEVEL || currentUser?.isCreator;

    return (
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        className="space-y-4 sm:space-y-6"
      >
        {/* Monetization Stats */}
        <div>
          <div className="flex items-center justify-between mb-3 sm:mb-4">
            <h3 className={cn(
              "text-base sm:text-lg font-bold",
              themeColors.text
            )}>
              Monetization
            </h3>
            <Badge variant={canMonetize ? "monetization" : "warning"}>
              {canMonetize ? "Active" : `Unlock at Level ${MONETIZATION_MIN_LEVEL}`}
            </Badge>
          </div>

          {/* Unlock Message */}
          {!canMonetize && (
            <div className={cn(
              "p-4 rounded-2xl mb-4",
              "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] via-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] to-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)]",
              "border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]"
            )}>
              <div className="flex items-center gap-3">
                <Lock className="w-6 h-6 text-[var(--arv-warning)]" />
                <div>
                  <h4 className="font-bold text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    Monetization Locked
                  </h4>
                  <p className="text-sm text-[color-mix(in_srgb,var(--arv-warning)_70%,transparent)] dark:text-[color-mix(in_srgb,var(--arv-warning)_70%,transparent)] mt-1">
                    Reach Level {MONETIZATION_MIN_LEVEL} to unlock monetization features. You need {Math.max(0, MONETIZATION_MIN_LEVEL - knownLevel(currentUser?.level))} more levels.
                  </p>
                  <ProgressBar
                    value={knownLevel(currentUser?.level)}
                    max={MONETIZATION_MIN_LEVEL}
                    label={`Progress to Level ${MONETIZATION_MIN_LEVEL}`}
                    color="amber"
                    size="sm"
                    className="mt-3"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Earnings Overview */}
          {canMonetize && (
            <>
              <div className={cn(
                "p-4 sm:p-6 rounded-2xl mb-4",
                "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] via-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] to-[color-mix(in_srgb,var(--arv-success)_10%,transparent)]",
                "border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]"
              )}>
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <div className="text-2xl sm:text-3xl font-bold text-[var(--arv-success)] dark:text-[var(--arv-success)]">
                      {currentUser?.totalEarned != null ? formatCoinsAsUsd(currentUser.totalEarned) : "—"}
                    </div>
                    <div className="text-sm text-[color-mix(in_srgb,var(--arv-success)_70%,transparent)] dark:text-[color-mix(in_srgb,var(--arv-success)_70%,transparent)]">
                      Lifetime Earnings
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-lg sm:text-xl font-bold text-[var(--arv-success)]">
                      {currentUser?.coins != null ? `${currentUser.coins.toLocaleString()} coins` : "—"}
                    </div>
                    <div className="text-xs text-[color-mix(in_srgb,var(--arv-success)_70%,transparent)] dark:text-[color-mix(in_srgb,var(--arv-success)_70%,transparent)]">
                      Balance
                    </div>
                  </div>
                </div>

                {/* Per-period revenue breakdown lives on the payout screen,
                    where it is summed from the real coin ledger. The panel no
                    longer prints fabricated zeroes for data it does not hold. */}
                <button
                  type="button"
                  onClick={() => navigate(NAVIGATION_PATHS.earnings)}
                  className="w-full text-xs font-medium text-[var(--arv-success)] dark:text-[var(--arv-success)] hover:underline"
                >
                  View earnings breakdown →
                </button>
              </div>

              {/* Monetization Stats Grid */}
              <div className="grid grid-cols-2 gap-2 sm:gap-4">
                {monetizationStats.map((stat, index) => {
                  const palette = STAT_COLOR_CLASSES[stat.color] || STAT_COLOR_CLASSES.purple;
                  return (
                    <motion.button
                      key={stat.label}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={{ delay: index * 0.1 }}
                      onClick={stat.navigate}
                      className={cn(
                        "p-3 sm:p-4 rounded-xl sm:rounded-2xl text-left",
                        themeColors.cardBg,
                        themeColors.cardBorder,
                        "transition-all duration-200 hover:scale-105"
                      )}
                      type="button"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <div className={cn("p-1.5 sm:p-2 rounded-lg", palette.bg)}>
                          {stat.icon === FaCoins ? (
                            <FaCoins className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                          ) : stat.icon === MdAdsClick ? (
                            <MdAdsClick className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                          ) : stat.icon === FaBullhorn ? (
                            <FaBullhorn className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                          ) : (
                            <stat.icon className={cn("w-4 h-4 sm:w-5 sm:h-5", palette.text)} />
                          )}
                        </div>
                        {stat.change && (
                          <span className="text-xs font-semibold text-[var(--arv-success)] tabular-nums">
                            {stat.change}
                          </span>
                        )}
                      </div>
                      <div className={cn(
                        "text-lg sm:text-xl font-bold mb-1 truncate tabular-nums",
                        themeColors.text
                      )}>
                        {stat.value}
                      </div>
                      <div className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                        {stat.label}
                      </div>
                    </motion.button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </motion.div>
    );
  };

  const renderAchievements = () => (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="space-y-4 sm:space-y-6"
    >
      <div className="flex items-center justify-between mb-3 sm:mb-4">
        <h3 className={cn(
          "text-base sm:text-lg font-bold",
          themeColors.text
        )}>
          Achievements
        </h3>
        <Badge variant="premium">
          {achievements.filter(a => a.unlocked).length}/{achievements.length}
        </Badge>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
        {achievements.map((achievement, index) => (
          <motion.div
            key={achievement.id}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: index * 0.1 }}
            className={cn(
              "p-3 sm:p-4 rounded-xl sm:rounded-2xl",
              achievement.unlocked
                ? "bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] via-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] to-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]"
                : cn(themeColors.cardBg, themeColors.cardBorder)
            )}
          >
            <div className="flex items-start justify-between mb-3">
              <div className={cn(
                "w-8 h-8 sm:w-9 sm:h-9 flex items-center justify-center rounded-lg text-base",
                achievement.unlocked
                  ? "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]"
                  : "bg-arv-surface-inset"
              )}>
                {/* Catalog icons are emoji strings, not components. */}
                <span aria-hidden="true">{achievement.icon}</span>
              </div>
              {achievement.unlocked ? (
                <Badge variant="success" className="text-xs">
                  <CheckCircle className="w-3 h-3 mr-1" />
                  Unlocked
                </Badge>
              ) : (
                <Badge variant="default" className="text-xs">
                  {achievement.progress == null ? 'Locked' : `${achievement.progress}%`}
                </Badge>
              )}
            </div>

            <h4 className={cn(
              "font-semibold mb-2 text-sm sm:text-base",
              achievement.unlocked
                ? "text-[var(--arv-success)] dark:text-[var(--arv-success)]"
                : themeColors.text
            )}>
              {achievement.title}
            </h4>

            <div className="flex items-center justify-between">
              <span className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                {achievement.rarity || achievement.category}
              </span>
              <span className="text-xs font-bold text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                +{achievement.points} pts
              </span>
            </div>

            {!achievement.unlocked && achievement.progress != null && (
              <ProgressBar
                value={achievement.progress}
                color="purple"
                size="sm"
                showLabel={false}
                className="mt-3"
              />
            )}
          </motion.div>
        ))}
      </div>
    </motion.div>
  );

  const renderQuickActions = () => (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="space-y-4 sm:space-y-6"
    >
      {/* Create Actions */}
      <div>
        <h3 className={cn(
          "text-base sm:text-lg font-bold mb-3 sm:mb-4",
          themeColors.text
        )}>
          Create Content
        </h3>
        <div className="grid grid-cols-2 gap-3">
          {quickActions.create.map((action, index) => (
            <motion.button
              key={action.label}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: index * 0.1 }}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => handleQuickAction(action.action)}
              className={cn(
                "relative p-3 sm:p-4 rounded-xl text-left",
                "shadow-lg hover:shadow-xl transition-all duration-200",
                `bg-gradient-to-br ${action.color}`
              )}
              type="button"
            >
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-2">
                  <action.icon className="w-4 h-4 sm:w-5 sm:h-5 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]" />
                  {action.shortcut && (
                    <span className="text-xs bg-white/20 text-onmedia px-1.5 py-0.5 rounded">
                      {action.shortcut}
                    </span>
                  )}
                </div>
                <h4 className="font-bold text-onmedia text-sm sm:text-base mb-1">{action.label}</h4>
                <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">{action.description}</p>
                {action.xpReward && (
                  <div className="text-xs text-[var(--arv-warning)] mt-1">
                    +{action.xpReward} XP
                  </div>
                )}
              </div>
            </motion.button>
          ))}
        </div>
      </div>

      {/* Monetization Actions */}
      <div>
        <h3 className={cn(
          "text-base sm:text-lg font-bold mb-3 sm:mb-4",
          themeColors.text
        )}>
          Monetization
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {quickActions.monetization.map((action, index) => (
            <motion.button
              key={action.label}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: index * 0.1 }}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => !action.disabled && handleQuickAction(action.action)}
              className={cn(
                "flex flex-col items-center justify-center p-3 rounded-xl",
                "transition-all duration-200 relative",
                action.disabled
                  ? "opacity-60 cursor-not-allowed bg-arv-surface-inset border border-[color-mix(in_srgb,var(--arv-border-subtle)_20%,transparent)] dark:border-[color-mix(in_srgb,var(--arv-border-subtle)_20%,transparent)]"
                  : cn(themeColors.cardBg, themeColors.cardBorder, "hover:shadow-md")
              )}
              type="button"
              disabled={action.disabled}
            >
              {action.disabled && (
                <div className="absolute inset-0 bg-black/10 dark:bg-black/20 rounded-xl flex items-center justify-center z-10">
                  <Lock className="w-4 h-4 text-arv-ink-secondary dark:text-arv-ink-secondary" />
                </div>
              )}
              <div className={cn(
                "p-2 rounded-lg mb-2",
                `bg-gradient-to-br ${action.color}`
              )}>
                {action.icon === FaCoins ? (
                  <FaCoins className="w-4 h-4 sm:w-5 sm:h-5 text-onmedia" />
                ) : action.icon === MdAdsClick ? (
                  <MdAdsClick className="w-4 h-4 sm:w-5 sm:h-5 text-onmedia" />
                ) : action.icon === FaBullhorn ? (
                  <FaBullhorn className="w-4 h-4 sm:w-5 sm:h-5 text-onmedia" />
                ) : (
                  <action.icon className="w-4 h-4 sm:w-5 sm:h-5 text-onmedia" />
                )}
              </div>
              <span className="text-xs font-medium text-center">{action.label}</span>
              {action.disabled && (
                <span className="text-xs text-[var(--arv-warning)] font-bold mt-1">
                  {action.disabledText}
                </span>
              )}
            </motion.button>
          ))}
        </div>
      </div>

      {/* Navigation Actions */}
      <div>
        <h3 className={cn(
          "text-base sm:text-lg font-bold mb-3 sm:mb-4",
          themeColors.text
        )}>
          Quick Navigation
        </h3>
        <div className="grid grid-cols-4 gap-2">
          {quickActions.navigate.map((action, index) => (
            <motion.button
              key={action.label}
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: index * 0.1 }}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => handleQuickAction(action.action)}
              className={cn(
                "flex flex-col items-center justify-center p-2 rounded-xl",
                "transition-all duration-200",
                themeColors.cardBg,
                themeColors.cardBorder,
                "hover:shadow-md"
              )}
              type="button"
            >
              <div className={cn(
                "p-1.5 rounded-lg mb-1.5",
                `bg-gradient-to-br ${action.color}`
              )}>
                <action.icon className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-onmedia" />
              </div>
              <span className="text-xs font-medium text-center">{action.label}</span>
            </motion.button>
          ))}
        </div>
      </div>
    </motion.div>
  );

  const renderThemeToggle = () => (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      className="mt-4 sm:mt-6"
    >
      <div className={cn(
        "p-4 rounded-2xl",
        themeColors.cardBg,
        themeColors.cardBorder
      )}>
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className={cn(
              "p-2 rounded-lg",
              theme === "dark"
                ? "bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)]"
                : "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)]"
            )}>
              {theme === "dark" ? (
                <Moon className="w-5 h-5 text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]" />
              ) : (
                <Sun className="w-5 h-5 text-[var(--arv-warning)] dark:text-[var(--arv-warning)]" />
              )}
            </div>
            <div>
              <h4 className={cn("font-bold", themeColors.text)}>
                {theme === "dark" ? "Dark Mode" : "Light Mode"}
              </h4>
              <p className={cn("text-xs", themeColors.subtext)}>
                {theme === "dark" ? "Easy on the eyes" : "Bright and clear"}
              </p>
            </div>
          </div>
          <button
            onClick={toggleTheme}
            className={cn(
              "relative w-12 h-6 rounded-full transition-all duration-300",
              theme === "dark"
                ? "bg-arvdoul-gradient"
                : "bg-gradient-to-r from-[var(--arv-warning)] to-[var(--arv-warning)]"
            )}
            type="button"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          >
            <div className={cn(
              "absolute top-1 w-4 h-4 rounded-full bg-white transition-all duration-300",
              theme === "dark" ? "left-7" : "left-1"
            )} />
          </button>
        </div>
      </div>
    </motion.div>
  );

  const renderStudioSuite = () => (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="space-y-4 sm:space-y-6"
    >
      <div>
        <div className="flex items-center justify-between mb-3 sm:mb-4">
          <h3 className={cn(
            "text-base sm:text-lg font-bold flex items-center gap-2",
            themeColors.text
          )}>
            <Sparkles className="w-4 h-4 text-[var(--arv-brand-violet)]" />
            Creator & AI Studio Hub
          </h3>
          <Badge variant="creator">PRO SUITE</Badge>
        </div>
        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mb-4">
          Next-gen creative suite: Viral hook AI, live audio stages, sound discovery & digital marketplace.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          {quickActions.creatorSuite?.map((tool, index) => (
            <motion.button
              key={tool.label}
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: index * 0.08 }}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => handleQuickAction(tool.action)}
              className={cn(
                "p-3.5 sm:p-4 rounded-2xl text-left border relative overflow-hidden",
                "transition-all duration-200 shadow-sm hover:shadow-lg",
                themeColors.cardBg,
                themeColors.cardBorder
              )}
              type="button"
            >
              <div className="flex items-start justify-between mb-2">
                <div className={cn(
                  "p-2.5 rounded-xl shadow-md",
                  `bg-gradient-to-br ${tool.color}`
                )}>
                  <tool.icon className="w-5 h-5 text-onmedia" />
                </div>
                {tool.badge && (
                  <span className={cn(
                    "text-[10px] font-bold px-2 py-0.5 rounded-full",
                    "bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]"
                  )}>
                    {tool.badge}
                  </span>
                )}
              </div>

              <h4 className={cn(
                "font-bold text-sm sm:text-base mb-1",
                themeColors.text
              )}>
                {tool.label}
              </h4>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary line-clamp-2">
                {tool.description}
              </p>

              <div className="mt-3 flex items-center text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] gap-1">
                <span>Launch Tool</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </div>
            </motion.button>
          ))}
        </div>
      </div>
    </motion.div>
  );

  const renderContent = () => {
    switch (activeTab) {
      case "dashboard":
        return (
          <>
            {renderDashboard()}
            {renderThemeToggle()}
          </>
        );
      case "studio":
        return (
          <>
            {renderStudioSuite()}
            {renderThemeToggle()}
          </>
        );
      case "actions":
        return (
          <>
            {renderQuickActions()}
            {renderThemeToggle()}
          </>
        );
      case "monetization":
        return (
          <>
            {renderMonetization()}
            {renderThemeToggle()}
          </>
        );
      case "achievements":
        return (
          <>
            {renderAchievements()}
            {renderThemeToggle()}
          </>
        );
      default:
        return (
          <>
            {renderDashboard()}
            {renderThemeToggle()}
          </>
        );
    }
  };

  return (
    <AnimatePresence>
      {isPanelOpen && (
        <>
          {/* Premium Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50"
            onClick={closePanel}
          >
            <div className="absolute inset-0 bg-black/80 backdrop-blur" />
            <div className="absolute inset-0 bg-gradient-to-br from-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] via-transparent to-[color-mix(in_srgb,var(--arv-info)_10%,transparent)]" />
          </motion.div>

          {/* Ultra Premium Panel */}
          <motion.div
            ref={panelRef}
            style={{
              y,
              opacity,
              height: panelHeight,
              maxHeight: "100vh",
              touchAction: "none",
              maxWidth: "100%"
            }}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={ANIMATION_CONFIG.panelSpring}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={0.1}
            dragMomentum={false}
            onDragEnd={handlePanelDragEnd}
            className={cn(
              "fixed bottom-0 left-0 right-0 z-50 rounded-t-3xl overflow-hidden",
              themeColors.panelBg,
              "border-t shadow-4xl",
              theme === "dark"
                ? "border-[color-mix(in_srgb,var(--arv-border-strong)_50%,transparent)]"
                : "border-[color-mix(in_srgb,var(--arv-border-subtle)_50%,transparent)]"
            )}
          >
            {/* Professional Drag Handle */}
            <div className="pt-3 sm:pt-4 pb-1 sm:pb-2 px-4 sm:px-6">
              <div className="flex justify-center items-center mb-1 sm:mb-2">
                <div
                  className="w-16 sm:w-20 h-1 sm:h-1.5 rounded-full shadow-lg"
                  style={{ background: BRAND_GRADIENT }}
                />
              </div>

              {/* Panel Header */}
              <div className="flex items-center justify-between mb-3 sm:mb-4">
                <div className="flex items-center space-x-2 sm:space-x-3">
                  <div className={cn(
                    "p-1.5 sm:p-2 rounded-lg sm:rounded-xl",
                    "bg-arvdoul-gradient",
                    "shadow-md"
                  )}>
                    <Zap className="w-4 h-4 sm:w-5 sm:h-5 text-onmedia" />
                  </div>
                  <div>
                    <h3 className={cn(
                      "text-lg sm:text-xl font-bold",
                      themeColors.text
                    )}>
                      Quick Access
                    </h3>
                    <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                      @{currentUser?.username || "user"} • {levelSystem.hasXp ? `Level ${levelSystem.currentLevel}` : "Level —"}
                    </p>
                  </div>
                </div>

                {/* Control Buttons */}
                <div className="flex items-center space-x-1 sm:space-x-2">
                  <button
                    onClick={toggleFullScreen}
                    className={cn(
                      "p-1.5 sm:p-2 rounded-full transition-all duration-200 hover:scale-110",
                      theme === "dark"
                        ? "hover:bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] text-arv-ink-muted hover:text-onmedia"
                        : "hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] text-arv-ink-secondary hover:text-arv-ink"
                    )}
                    aria-label={isFullScreen ? "Minimize" : "Maximize"}
                    type="button"
                  >
                    {isFullScreen ? (
                      <ChevronDown className="w-4 h-4 sm:w-5 sm:h-5" />
                    ) : (
                      <ChevronUp className="w-4 h-4 sm:w-5 sm:h-5" />
                    )}
                  </button>
                  <button
                    onClick={closePanel}
                    className={cn(
                      "p-1.5 sm:p-2 rounded-full transition-all duration-200 hover:scale-110",
                      theme === "dark"
                        ? "hover:bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_80%,transparent)] text-arv-ink-muted hover:text-onmedia"
                        : "hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] text-arv-ink-secondary hover:text-arv-ink"
                    )}
                    aria-label="Close Panel"
                    type="button"
                  >
                    <X className="w-4 h-4 sm:w-5 sm:h-5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Search Bar */}
            {renderSearchBar()}

            {/* Main Content Area */}
            <div
              ref={scrollContainerRef}
              className="px-4 sm:px-6 pb-20 sm:pb-32 overflow-y-auto"
              style={{
                height: "calc(100% - 140px)",
                scrollBehavior: "smooth",
                WebkitOverflowScrolling: "touch"
              }}
            >
              {/* User Profile Section */}
              {renderUserProfile()}

              {/* Navigation Tabs */}
              <div className="mt-4 sm:mt-6 mb-4 sm:mb-6">
                <div className="flex overflow-x-auto pb-2 -mx-4 sm:mx-0 px-4 sm:px-0 sm:flex sm:space-x-1 sm:p-1 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-inset)_50%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-surface-raised)_50%,transparent)]">
                  {[
                    { id: "dashboard", label: "Dashboard", icon: BarChart3 },
                    { id: "studio", label: "Studio Hub", icon: Sparkles },
                    { id: "actions", label: "Actions", icon: Zap },
                    { id: "monetization", label: "Monetization", icon: DollarSign },
                    { id: "achievements", label: "Achievements", icon: Trophy }
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={cn(
                        "flex-shrink-0 py-2 px-3 sm:px-4 rounded-lg text-xs sm:text-sm font-medium transition-all duration-200",
                        "flex items-center justify-center space-x-1.5 sm:space-x-2 mx-0.5 sm:mx-0",
                        activeTab === tab.id
                          ? "bg-arv-surface-raised shadow-sm"
                          : "hover:bg-white/50 dark:hover:bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_50%,transparent)]"
                      )}
                      type="button"
                    >
                      <tab.icon className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                      <span>{tab.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Tab Content */}
              <div className="mt-4 sm:mt-6">
                {renderContent()}
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
});

QuickAccessPanel.displayName = 'QuickAccessPanel';

export default QuickAccessPanel;