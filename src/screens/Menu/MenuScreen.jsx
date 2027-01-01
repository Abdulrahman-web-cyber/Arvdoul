// src/screens/Menu/MenuScreen.jsx

import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
import { useState, useCallback, useMemo, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Sparkles,
  Radio,
  Music,
  ShoppingBag,
  TrendingUp,
  Home,
  User,
  MessageCircle,
  Bell,
  Bookmark,
  Video,
  Image as ImageIcon,
  Calendar,
  Layers,
  PlayCircle,
  Trophy,
  Coins,
  Gift,
  Settings,
  Shield,
  ShieldCheck,
  Palette,
  HelpCircle,
  LogOut,
  ChevronRight,
  ChevronDown,
  Compass,
  PlusCircle,
  Zap,
  Sliders,
  Flame,
  Award,
  Wallet,
  CheckCircle2,
  ArrowUpRight,
  Megaphone,
  Handshake,
  Search,
  Crown,
  Landmark,
  ShieldOff,
  Activity,
  FolderOpen,
  BarChart3,
  Wifi,
  GitMerge,
  Star,
} from "lucide-react";
import { useTheme } from "../../context/ThemeContext";
import { useAuth } from "../../context/AuthContext";
import { useAppStore } from "../../store/appStore";
import { useNavBadges } from "../../hooks/useNavBadges";
import { useFeatureFlag } from "../../hooks/useFeatureFlag.js";
import {
  pickHandle,
  deriveHandle,
  resolveActorName,
  resolveAvatarUrl,
  resolveVerifiedFlag,
  resolveCreatorFlag,
  resolveLevelValue,
  resolveActiveTitleId,
  readStandingScore,
} from "../../services/profileReadModel.js";
import {
  levelSystemService,
  getLevelInfo,
  getCitizenTier,
  getRankTitle,
} from "../../services/levelSystemService.js";
import { useAdaptiveMaterial } from "../../hooks/useAdaptiveMaterial.js";
import { fetchAdminStatus } from "../../services/callableService.js";
import { getMonetizationService } from "../../services/monetizationService.js";
import { readWarmAdminStatus, writeWarmAdminStatus } from "../../utils/localContentCache.js";
import { resolveSubscriptionEntitlement } from "../../shared/levelConfig.cjs";
import { tokens, BRAND_GRADIENT, brandCanvasBackground, brandRgba } from "../../design-system/tokens.js";
import { LazyImage } from "../../components/Shared/LazyImage";
import { Dialog } from "../../components/UI/Dialog.jsx";
import { cn } from "../../lib/utils";

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.03, delayChildren: 0.03 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 12, scale: 0.98 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { type: "spring", stiffness: 360, damping: 28 },
  },
};

const DEFAULT_OPEN_MENU_GROUPS = ["community", "creator"];

const HUB_GROUPS = [
  {
    id: "community",
    title: "Digital Nation & Economy",
    subtitle: "Passport, citizen levels, coins, wallet, rankings & communities",
    icon: Landmark,
    accent: tokens.color.semantic.warning,
  },
  {
    id: "creator",
    title: "Creator Studio & Monetization",
    subtitle: "Video, audio, thumbnails, ads, partnerships & payouts",
    icon: Sparkles,
    accent: tokens.color.brand.violet,
  },
  {
    id: "social",
    title: "Social, Media & Live",
    subtitle: "Feed, Sparks, Spaces, Explore, messaging & saved collections",
    icon: Compass,
    accent: tokens.color.brand.blue,
  },
  {
    id: "system",
    title: "Account, Safety & Governance",
    subtitle: "Profile, privacy, blocked accounts, theme & offline sync",
    icon: Settings,
    accent: "#64748B",
  },
];

function getMenuGroupsStorageKey(uid) {
  return `arvdoul:menu_open_groups:${uid || "anon"}`;
}

function readPersistedMenuGroups(uid) {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_OPEN_MENU_GROUPS;
    }
    const raw = window.localStorage.getItem(getMenuGroupsStorageKey(uid));
    if (!raw) return DEFAULT_OPEN_MENU_GROUPS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_OPEN_MENU_GROUPS;
    const validIds = new Set(HUB_GROUPS.map((g) => g.id));
    return parsed.filter((id) => validIds.has(id));
  } catch {
    return DEFAULT_OPEN_MENU_GROUPS;
  }
}

function writePersistedMenuGroups(uid, groupIds) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(getMenuGroupsStorageKey(uid), JSON.stringify(groupIds));
  } catch (error) { logIgnored('src/screens/Menu/MenuScreen.jsx:163')(error);
    // Ignore storage quota or private-mode restrictions
  }
}

export default function MenuScreen() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { user, userProfile, signOut } = useAuth();
  const { currentUser } = useAppStore();
  const unreadCounts = useNavBadges();
  const aiStudioEnabled = useFeatureFlag("ai.studio");
  const { tier: materialTier, blurEnabled, motionEnabled } = useAdaptiveMaterial();

  const [activeCategory, setActiveCategory] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [liveLevelInfo, setLiveLevelInfo] = useState(null);
  const [coinBalance, setCoinBalance] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const activeUser = useMemo(() => {
    if (userProfile && currentUser) return { ...user, ...userProfile, ...currentUser };
    return currentUser || userProfile || user || null;
  }, [user, userProfile, currentUser]);

  const activeUid = activeUser?.uid || activeUser?.id || user?.uid || null;

  const [openGroupIds, setOpenGroupIds] = useState(() => readPersistedMenuGroups(activeUid));

  useEffect(() => {
    setOpenGroupIds(readPersistedMenuGroups(activeUid));
  }, [activeUid]);

  useEffect(() => {
    if (!activeUid) {
      setCoinBalance(null);
      return undefined;
    }
    let cancelled = false;
    const loadBalance = () => {
      getMonetizationService().getBalance(activeUid)
        .then((value) => {
          if (!cancelled) setCoinBalance(typeof value === 'number' ? value : null);
        })
        .catch(logIgnored('src/screens/Menu/MenuScreen.jsx:coinBalance'));
    };
    loadBalance();
    const onBalanceUpdated = (evt) => {
      if (evt?.detail?.userId && evt.detail.userId !== activeUid) return;
      loadBalance();
    };
    window.addEventListener('arvdoul:balance_updated', onBalanceUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:balance_updated', onBalanceUpdated);
    };
  }, [activeUid]);

  useEffect(() => {
    if (!activeUid) {
      setLiveLevelInfo(null);
      return undefined;
    }
    let cancelled = false;
    const loadLevel = (force = false) => {
      levelSystemService
        .getLevelInfo(activeUid, { force })
        .then((info) => {
          if (!cancelled && info) setLiveLevelInfo(info);
        })
        .catch(logIgnored('src/screens/Menu/MenuScreen.jsx:126'));
    };
    loadLevel(false);

    const onXpChange = (evt) => {
      const detail = evt?.detail;
      if (detail?.userId && detail.userId !== activeUid) return;
      levelSystemService.invalidate?.(activeUid);
      loadLevel(true);
    };
    window.addEventListener("arvdoul:xp_updated", onXpChange);
    window.addEventListener("arvdoul:level_up", onXpChange);
    return () => {
      cancelled = true;
      window.removeEventListener("arvdoul:xp_updated", onXpChange);
      window.removeEventListener("arvdoul:level_up", onXpChange);
    };
  }, [activeUid]);

  useEffect(() => {
    if (!activeUid) {
      setIsAdmin(false);
      return undefined;
    }
    let cancelled = false;
    const warm = readWarmAdminStatus(activeUid);
    if (warm === false) setIsAdmin(false);
    fetchAdminStatus()
      .then((allowed) => {
        writeWarmAdminStatus(activeUid, Boolean(allowed));
        if (!cancelled) setIsAdmin(Boolean(allowed));
      })
      .catch(() => {
        if (!cancelled) setIsAdmin(false);
      });
    return () => { cancelled = true; };
  }, [activeUid]);

  const activePlan = useMemo(() => {
    const mirrored = activeUser?.subscription && typeof activeUser.subscription === "object"
      ? activeUser.subscription
      : (activeUser?.subscriptionTier
        ? {
            tier: activeUser.subscriptionTier,
            status: activeUser.subscriptionStatus || "active",
            currentPeriodEnd: activeUser.subscriptionCurrentPeriodEnd || null,
          }
        : null);
    const entitlement = mirrored ? resolveSubscriptionEntitlement(mirrored, Date.now()) : null;
    return entitlement?.active && entitlement.tier ? { tier: entitlement.tier } : null;
  }, [activeUser]);

  const userDisplayName = resolveActorName(
    [activeUser?.displayName, activeUser?.name],
    activeUid
  );
  const userHandle = pickHandle([activeUser?.username]) || deriveHandle(userDisplayName);
  const userAvatar = resolveAvatarUrl(activeUser?.photoURL, userDisplayName, activeUid);
  const isVerified = resolveVerifiedFlag(activeUser);
  const activeTitleId = resolveActiveTitleId(activeUser);
  const standingScore = readStandingScore(activeUser?.reputationScore, activeUser?.reputation);

  const levelSummary = useMemo(() => {
    const profileLevel = resolveLevelValue(activeUser?.level, liveLevelInfo?.level);
    const liveLevel = Number.isFinite(Number(liveLevelInfo?.level)) ? Number(liveLevelInfo.level) : null;
    const rawExp = liveLevelInfo?.experience ?? activeUser?.experience ?? activeUser?.xp;
    const exp = Number.isFinite(Number(rawExp)) ? Number(rawExp) : null;
    const mathInfo = exp !== null ? getLevelInfo(exp) : null;
    const levels = [profileLevel, liveLevel, mathInfo?.level].filter((value) => Number.isFinite(value));
    // An unknown level is unavailable, never Level 1. A real XP value may still
    // resolve a level through the canonical curve.
    const resolvedLevel = levels.length > 0 ? Math.max(...levels) : null;
    const tier = resolvedLevel !== null ? getCitizenTier(resolvedLevel) : null;
    const rankTitle = liveLevelInfo?.rankTitle || (resolvedLevel !== null ? getRankTitle(resolvedLevel) : null);
    return {
      level: resolvedLevel,
      progress: Number.isFinite(liveLevelInfo?.progress) ? liveLevelInfo.progress : (mathInfo?.progress ?? null),
      xpToNext: liveLevelInfo?.xpToNext ?? mathInfo?.xpToNext ?? null,
      isMaxLevel: Boolean(liveLevelInfo?.isMaxLevel ?? mathInfo?.isMaxLevel),
      tier,
      rankTitle,
    };
  }, [activeUser, liveLevelInfo]);

  const isCreator = resolveCreatorFlag(activeUser, user, levelSummary.level);

  // Balance comes from users_private through the cached monetization service,
  // never the world-readable users/{uid}.coins seed.
  const userCoins = typeof coinBalance === "number" ? coinBalance : null;
  const formattedCoins =
    userCoins === null
      ? "—"
      : userCoins >= 1000
        ? `${(userCoins / 1000).toFixed(1)}k`
        : `${userCoins}`;

  const quickLaunchers = useMemo(() => {
    const items = [
      {
        title: "Digital Passport",
        desc: "Citizen ID, visas & rank",
        icon: ShieldCheck,
        accent: tokens.color.semantic.warning,
        path: "/passport",
        badge: "ID",
      },
      {
        title: "Create Post",
        desc: "Media, polls & Q&A",
        icon: PlusCircle,
        accent: tokens.color.brand.violet,
        useBrandGradient: true,
        path: "/create-post",
        badge: "Compose",
      },
      {
        title: "Video Studio Pro",
        desc: "Multi-track Sparks editor",
        icon: Video,
        accent: tokens.color.brand.indigo,
        path: "/video-editor",
        badge: "Studio",
      },
      ...(aiStudioEnabled
        ? [
            {
              title: "AI Co-Pilot",
              desc: "Hooks, scripts & captions",
              icon: Sparkles,
              accent: tokens.color.brand.blue,
              path: "/ai-studio",
              badge: "AI",
            },
          ]
        : []),
      {
        title: "Audio Studio",
        desc: "Stems & waveform FX",
        icon: Music,
        accent: tokens.color.semantic.success,
        path: "/audio-editor",
        badge: "Audio",
      },
      {
        title: "Thumbnail Lab",
        desc: "Poster & layer designer",
        icon: ImageIcon,
        accent: tokens.color.brand.cyan,
        path: "/thumbnail-designer",
        badge: "Design",
      },
    ];
    return items;
  }, [aiStudioEnabled]);

  const allHubItems = useMemo(() => {
    const items = [
      // Digital Nation, Civic Progression & Economy
      {
        id: "passport",
        category: "community",
        icon: ShieldCheck,
        label: "Digital Commonwealth Passport",
        description: "Sovereign citizen dossier, diplomatic visas & civic stamps",
        color: tokens.color.semantic.warning,
        path: "/passport",
        badge: levelSummary.level != null ? `Lvl ${levelSummary.level}` : 'Level unavailable',
      },
      {
        id: "progress",
        category: "community",
        icon: TrendingUp,
        label: "Progression & Level Roadmap",
        description: "XP curve, citizen tiers & milestone coin bonuses",
        color: tokens.color.brand.indigo,
        path: "/progress",
        badge: levelSummary.rankTitle || 'Rank unavailable',
      },
      {
        id: "levels-roadmap",
        category: "community",
        icon: Crown,
        label: "Royal & Citizen Roadmap",
        description: "Full 100-level roadmap, royal titles & civic gates",
        color: tokens.color.brand.violet,
        path: "/levels",
        badge: "Ranks",
      },
      {
        id: "titles",
        category: "community",
        icon: Award,
        label: "Civic & Nobility Titles",
        description: "Ceremonial honours, badges & provenance",
        color: tokens.color.brand.violet,
        path: "/titles",
        badge: activeTitleId ? "Active" : "Titles",
      },
      {
        id: "reputation",
        category: "community",
        icon: Zap,
        label: "Civic Trust & Reputation",
        description: "Standing score, influence & community trust",
        color: tokens.color.semantic.success,
        path: "/reputation",
        badge: standingScore !== null ? `${Math.round(standingScore)}` : "Rep",
      },
      {
        id: "perks",
        category: "community",
        icon: Gift,
        label: "Perks & Gift Treasury",
        description: "Tier perks, level-up coin rewards & gift catalog",
        color: tokens.color.brand.blue,
        path: "/perks",
        badge: "Rewards",
      },
      {
        id: "coins",
        category: "community",
        icon: Coins,
        label: "Coin Treasury & Top-Up",
        description: "Acquire ARVDOUL Coins & send creator tips",
        color: tokens.color.semantic.warning,
        path: "/coins",
        badge: userCoins !== null ? `${formattedCoins} Coins` : "Coins",
      },
      {
        id: "wallet",
        category: "community",
        icon: Wallet,
        label: "Sovereign Wallet & Ledger",
        description: "Transaction ledger, memberships & creator payouts",
        color: tokens.color.semantic.successLight,
        path: "/wallet",
        badge: "Ledger",
      },
      {
        id: "subscription",
        category: "community",
        icon: Star,
        label: "Arvdoul Plus & Subscriptions",
        description: "Manage memberships, creator subscriptions & perks",
        color: tokens.color.brand.violet,
        path: "/subscription",
        badge: "Plus",
      },
      {
        id: "rankings",
        category: "community",
        icon: Trophy,
        label: "Citizen & Creator Rankings",
        description: "Top creators, XP leaders & regional standing",
        color: tokens.color.semantic.warningLight,
        path: "/rankings",
        badge: "Board",
      },
      {
        id: "community",
        category: "community",
        icon: Landmark,
        label: "Communities & Assemblies",
        description: "Join civic circles, topic hubs & guild channels",
        color: tokens.color.brand.blue,
        path: "/community",
        badge: null,
      },
      {
        id: "events",
        category: "community",
        icon: Calendar,
        label: "Nation Events & Summits",
        description: "Live town halls, creator meetups & RSVP passes",
        color: tokens.color.semantic.success,
        path: "/event",
        badge: null,
      },
      {
        id: "badges",
        category: "community",
        icon: Award,
        label: "Achievements & Honors",
        description: "Verified milestones and earned platform achievements",
        color: tokens.color.brand.violet,
        path: "/badges",
        badge: null,
      },

      // Creator Suite & Monetization
      ...(aiStudioEnabled
        ? [
            {
              id: "ai-studio",
              category: "creator",
              icon: Sparkles,
              label: "AI Creator Co-Pilot",
              description: "Viral hooks, scriptwriting & multi-lingual drafts",
              color: tokens.color.brand.violet,
              path: "/ai-studio",
              badge: "AI Pro",
            },
          ]
        : []),
      {
        id: "video-editor",
        category: "creator",
        icon: Video,
        label: "Video Studio Pro",
        description: "Multi-track timeline editor with filters & overlays",
        color: tokens.color.brand.indigo,
        path: "/video-editor",
        badge: "Pro",
      },
      {
        id: "audio-editor",
        category: "creator",
        icon: Music,
        label: "Audio Editor & Synthesizer",
        description: "Multi-waveform splicing & studio normalization",
        color: tokens.color.brand.cyan,
        path: "/audio-editor",
        badge: "Studio",
      },
      {
        id: "thumbnail-designer",
        category: "creator",
        icon: Sliders,
        label: "Thumbnail & Poster Studio",
        description: "Layer typography, brand presets & high-DPI export",
        color: tokens.color.brand.blue,
        path: "/thumbnail-designer",
        badge: "Design",
      },
      {
        id: "create-story",
        category: "creator",
        icon: Flame,
        label: "Create 24h Vibe",
        description: "Share ephemeral moments with stickers & polls",
        color: "#F97316",
        path: "/create-story",
        badge: null,
      },
      {
        id: "collaboration",
        category: "creator",
        icon: Layers,
        label: "Collaboration Studio",
        description: "Co-authored projects & shared creator workspaces",
        color: tokens.color.brand.violet,
        path: "/collaboration",
        badge: "Collab",
      },
      {
        id: "advertising-center",
        category: "creator",
        icon: Megaphone,
        label: "Advertising Center",
        description: "Launch campaigns, boosted Sparks, billing & analytics",
        color: tokens.color.brand.blue,
        path: "/ads",
        badge: "Ads",
      },
      {
        id: "create-ad-campaign",
        category: "creator",
        icon: PlusCircle,
        label: "Create Ad Campaign",
        description: "Build sponsored feed, Sparks & search promotions",
        color: tokens.color.brand.violet,
        path: "/ads/create",
        badge: "New",
      },
      {
        id: "video-analytics",
        category: "creator",
        icon: BarChart3,
        label: "Spark & Video Analytics",
        description: "Watch-time retention, completion & velocity trends",
        color: tokens.color.brand.cyan,
        path: "/video-analytics",
        badge: "Sparks",
      },
      {
        id: "brand-partnerships",
        category: "creator",
        icon: Handshake,
        label: "Brand Partnerships",
        description: "Deliverables, ad disclosures & sponsor authorizations",
        color: tokens.color.brand.indigo,
        path: "/collaboration?tab=partnerships",
        badge: "Partner",
      },
      {
        id: "creator-dashboard",
        category: "creator",
        icon: TrendingUp,
        label: "Creator Dashboard & Analytics",
        description: "Audience retention, reach & coin revenue breakdown",
        color: tokens.color.semantic.success,
        path: "/creator/dashboard",
        badge: "Stats",
      },
      {
        id: "creator-onboarding",
        category: "creator",
        icon: Award,
        label: "Creator Verification & Standing",
        description: "Unlock creator accreditation & monetization tools",
        color: tokens.color.brand.violet,
        path: "/creator/onboarding",
        badge: isCreator ? "Active" : "Apply",
      },
      {
        id: "creator-payout",
        category: "creator",
        icon: Wallet,
        label: "Monetization & Payouts",
        description: "Connect payouts, view settlements & referral revenue",
        color: tokens.color.semantic.warning,
        path: "/creator-payout",
        badge: "Earn",
      },

      // Social, Discovery & Comms
      {
        id: "home",
        category: "social",
        icon: Home,
        label: "Home Feed",
        description: "Curated citizen posts, Vibes & community debates",
        color: tokens.color.brand.indigo,
        path: "/home",
        badge: null,
      },
      {
        id: "videos",
        category: "social",
        icon: PlayCircle,
        label: "Sparks & Short Video",
        description: "Full-screen vertical Spark videos & creator clips",
        color: tokens.color.brand.blue,
        path: "/videos",
        badge: "Sparks",
      },
      {
        id: "spaces",
        category: "social",
        icon: Radio,
        label: "Live Audio Spaces",
        description: "Interactive voice lounges with stage speakers",
        color: tokens.color.semantic.error,
        path: "/spaces",
        badge: "Live",
      },
      {
        id: "sounds",
        category: "social",
        icon: Music,
        label: "Sounds & Audio Library",
        description: "Discover trending tracks for Sparks and Vibes",
        color: tokens.color.brand.violet,
        path: "/sounds",
        badge: "Audio",
      },
      {
        id: "marketplace",
        category: "social",
        icon: ShoppingBag,
        label: "Creator Marketplace",
        description: "Digital assets, LUTs, audio stems & creative packs",
        color: tokens.color.semantic.success,
        path: "/marketplace",
        badge: "Store",
      },
      {
        id: "polls",
        category: "social",
        icon: TrendingUp,
        label: "Civic & Community Polls",
        description: "Vote on nation initiatives & audience consensus",
        color: tokens.color.brand.blue,
        path: "/polls",
        badge: "Vote",
      },
      {
        id: "messages",
        category: "social",
        icon: MessageCircle,
        label: "Direct Messages & Calls",
        description: "Encrypted private chats, groups & voice/video calls",
        color: tokens.color.brand.cyan,
        path: "/messages",
        badge: unreadCounts?.messages ? `${unreadCounts.messages} new` : null,
      },
      {
        id: "notifications",
        category: "social",
        icon: Bell,
        label: "Notifications & Requests",
        description: "Live activity, follow/friend requests & tips",
        color: tokens.color.semantic.warning,
        path: "/notifications",
        badge: unreadCounts?.notifications ? `${unreadCounts.notifications}` : null,
      },
      {
        id: "search",
        category: "social",
        icon: Search,
        label: "Global Search & Discovery",
        description: "Find citizens, Sparks, posts, communities & events",
        color: tokens.color.brand.blue,
        path: "/search",
        badge: "Explore",
      },
      {
        id: "live",
        category: "social",
        icon: Radio,
        label: "Live Broadcasts & Streams",
        description: "Watch real-time creator broadcasts or go live",
        color: tokens.color.semantic.error,
        path: "/live",
        badge: "Live",
      },
      {
        id: "saved",
        category: "social",
        icon: Bookmark,
        label: "Saved Posts & Bookmarks",
        description: "Review bookmarked posts, Sparks and audio notes",
        color: tokens.color.brand.violet,
        path: "/saved",
        badge: null,
      },
      {
        id: "collections",
        category: "social",
        icon: FolderOpen,
        label: "Collections & Folders",
        description: "Organize saved content into private themed folders",
        color: tokens.color.brand.indigo,
        path: "/collections",
        badge: "Folders",
      },

      // System & Governance
      {
        id: "profile",
        category: "system",
        icon: User,
        label: "My Citizen Profile",
        description: "Manage bio, grid showcase & verification status",
        color: tokens.color.brand.violet,
        path: "/profile",
        badge: null,
      },
      {
        id: "settings",
        category: "system",
        icon: Settings,
        label: "Account & App Settings",
        description: "Security, 2FA, linked sign-in methods & language",
        color: "#64748B",
        path: "/settings",
        badge: null,
      },
      {
        id: "privacy",
        category: "system",
        icon: Shield,
        label: "Privacy & Audience Controls",
        description: "Private profile, visibility scopes & messaging rules",
        color: tokens.color.semantic.success,
        path: "/settings#privacy",
        badge: null,
      },
      {
        id: "blocked",
        category: "system",
        icon: ShieldOff,
        label: "Blocked & Muted Accounts",
        description: "Review and manage safety filters across Arvdoul",
        color: tokens.color.semantic.error,
        path: "/settings/blocked",
        badge: null,
      },
      {
        id: "appearance",
        category: "system",
        icon: Palette,
        label: "Theme & Motion Preferences",
        description: "Dark/Light themes, reduce motion & localization",
        color: tokens.color.brand.indigo,
        path: "/settings#appearance",
        badge: null,
      },
      {
        id: "data-usage",
        category: "system",
        icon: Activity,
        label: "Data Saver & Cache",
        description: "Inspect browser storage, clear cache & export GDPR data",
        color: tokens.color.brand.blue,
        path: "/settings/data-usage",
        badge: null,
      },
      {
        id: "offline-sync",
        category: "system",
        icon: Wifi,
        label: "Offline Sync & Connection",
        description: "Monitor connectivity and drain pending offline writes",
        color: tokens.color.semantic.success,
        path: "/offline",
        badge: null,
      },
      {
        id: "sync-conflicts",
        category: "system",
        icon: GitMerge,
        label: "Sync Conflict Manager",
        description: "Inspect or discard queued local offline operations",
        color: tokens.color.brand.indigo,
        path: "/conflicts",
        badge: null,
      },
      ...(isAdmin
        ? [
            {
              id: "admin-console",
              category: "system",
              icon: ShieldCheck,
              label: "Admin Governance Console",
              description: "Moderation queue, verifications, flags & audit logs",
              color: tokens.color.semantic.warning,
              path: "/admin",
              badge: "Admin",
            },
            {
              id: "admin-growth",
              category: "system",
              icon: TrendingUp,
              label: "Growth & Retention",
              description: "Activation, cohorts, DAU/MAU and referral conversion",
              color: tokens.color.semantic.info,
              path: "/admin/growth",
              badge: null,
            },
            {
              id: "admin-access",
              category: "system",
              icon: Shield,
              label: "Admin & Owner Access",
              description: "Claim ownership or manage the admin roster",
              color: tokens.color.semantic.warning,
              path: "/admin/access",
              badge: null,
            },
          ]
        : [
            {
              id: "admin-access",
              category: "system",
              icon: Shield,
              label: "Admin & Owner Access",
              description: "Platform owners can claim their first admin grant here",
              color: tokens.color.semantic.warning,
              path: "/admin/access",
              badge: null,
            },
          ]),
      {
        id: "help",
        category: "system",
        icon: HelpCircle,
        label: "Help Center & Guidelines",
        description: "Commonwealth charter, FAQs & support tickets",
        color: tokens.color.brand.blue,
        path: "/help",
        badge: null,
      },
      {
        id: "about-arvdoul",
        category: "system",
        icon: Award,
        label: "About Arvdoul",
        description: "Platform overview, trust standards & publisher transparency",
        color: tokens.color.brand.indigo,
        path: "/about",
        badge: null,
      },
      {
        id: "legal-privacy",
        category: "system",
        icon: Shield,
        label: "Privacy Policy & Ad Choices",
        description: "How data is handled and how ad consent is managed",
        color: tokens.color.brand.violet,
        path: "/privacy",
        badge: null,
      },
      {
        id: "legal-terms",
        category: "system",
        icon: ShieldCheck,
        label: "Terms & Cookie Policy",
        description: "Platform terms of service and cookie disclosures",
        color: tokens.color.brand.blue,
        path: "/terms",
        badge: null,
      },
      {
        id: "contact-arvdoul",
        category: "system",
        icon: MessageCircle,
        label: "Contact & Trust Desk",
        description: "Direct email and privacy / abuse inquiry channels",
        color: tokens.color.semantic.success,
        path: "/contact",
        badge: null,
      },
    ];
    return items;
  }, [
    aiStudioEnabled,
    activeTitleId,
    formattedCoins,
    isAdmin,
    isCreator,
    levelSummary.level,
    levelSummary.rankTitle,
    standingScore,
    unreadCounts,
    userCoins,
  ]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allHubItems.filter((item) => {
      const matchesCategory = activeCategory === "all" || item.category === activeCategory;
      const matchesSearch =
        q === "" ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.badge && String(item.badge).toLowerCase().includes(q));
      return matchesCategory && matchesSearch;
    });
  }, [allHubItems, activeCategory, searchQuery]);

  const handleLogout = useCallback(async () => {
    try {
      await signOut();
      navigate("/login");
    } catch (error) {
      __log.error("Logout error:", error);
    }
  }, [signOut, navigate]);

  const categories = useMemo(() => {
    const definitions = [
      { id: "all", label: "All Hub" },
      { id: "community", label: "Digital Nation" },
      { id: "creator", label: "Creator Studio" },
      { id: "social", label: "Social & Feeds" },
      { id: "system", label: "Settings" },
    ];
    return definitions.map((cat) => ({
      ...cat,
      count: cat.id === "all"
        ? allHubItems.length
        : allHubItems.filter((item) => item.category === cat.id).length,
    }));
  }, [allHubItems]);

  const groupedDirectory = useMemo(() => {
    return HUB_GROUPS.map((group) => ({
      ...group,
      items: filteredItems.filter((item) => item.category === group.id),
    })).filter((group) => group.items.length > 0);
  }, [filteredItems]);

  const isFilteringHub = searchQuery.trim().length > 0 || activeCategory !== "all";
  const openGroupSet = useMemo(() => new Set(openGroupIds), [openGroupIds]);
  const allVisibleGroupsOpen = useMemo(
    () => groupedDirectory.length > 0 && groupedDirectory.every((group) => isFilteringHub || openGroupSet.has(group.id)),
    [groupedDirectory, isFilteringHub, openGroupSet]
  );

  const toggleMenuGroup = useCallback((groupId) => {
    setOpenGroupIds((prev) => {
      const next = prev.includes(groupId)
        ? prev.filter((id) => id !== groupId)
        : [...prev, groupId];
      writePersistedMenuGroups(activeUid, next);
      return next;
    });
  }, [activeUid]);

  const handleToggleAllGroups = useCallback(() => {
    setOpenGroupIds((prev) => {
      const visibleIds = groupedDirectory.map((g) => g.id);
      const everyOpen = visibleIds.length > 0 && visibleIds.every((id) => prev.includes(id));
      const next = everyOpen
        ? prev.filter((id) => !visibleIds.includes(id))
        : Array.from(new Set([...prev, ...visibleIds]));
      writePersistedMenuGroups(activeUid, next);
      return next;
    });
  }, [groupedDirectory, activeUid]);

  return (
    <div
      data-material-tier={materialTier}
      className={cn(
        "relative min-h-[100dvh] overflow-hidden text-arv-ink transition-colors duration-200"
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute -top-28 right-0 h-72 w-72 rounded-full blur-3xl opacity-30"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.35)} 0%, transparent 72%)` }}
        />
        <div
          className="absolute top-[42%] -left-24 h-64 w-64 rounded-full blur-3xl opacity-20"
          style={{ background: `radial-gradient(circle, ${brandRgba(0.24)} 0%, transparent 74%)` }}
        />
      </div>
      <div className="relative z-10 max-w-4xl mx-auto px-4 py-6 pb-28">
        {/* Citizen Passport Identity Card */}
        <motion.section
          initial={motionEnabled ? { opacity: 0, y: -12 } : false}
          animate={{ opacity: 1, y: 0 }}
          aria-label="Citizen identity summary"
          className="arv-glass-c mb-6 p-5 rounded-3xl transition-colors"
        >
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <div className="relative shrink-0">
                {userAvatar ? (
                  <LazyImage
                    src={userAvatar}
                    alt={userDisplayName}
                    className="w-16 h-16 rounded-2xl object-cover ring-2 ring-arvdoul-purple/40 shadow-lg"
                  />
                ) : (
                  <div
                    className="w-16 h-16 rounded-2xl flex items-center justify-center text-onmedia text-2xl font-black shadow-lg"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    {userDisplayName.charAt(0).toUpperCase()}
                  </div>
                )}
                {isVerified && (
                  <div
                    title="Verified Citizen"
                    className={cn(
                      "absolute -bottom-1 -right-1 w-5 h-5 rounded-full ring-2 ring-[var(--arv-canvas)] flex items-center justify-center"
                    )}
                    style={{ backgroundColor: tokens.color.brand.blue }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-onmedia" aria-hidden="true" />
                  </div>
                )}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl sm:text-2xl font-black tracking-tight truncate">
                    {userDisplayName}
                  </h1>
                  {isCreator && (
                    <span className="px-2 py-0.5 rounded-md bg-arvdoul-purple/15 border border-arvdoul-purple/30 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] text-[10px] font-extrabold uppercase tracking-wider">
                      Creator
                    </span>
                  )}
                  {activePlan?.tier && (
                    <span className="px-2 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-[10px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1">
                      <Crown className="w-3 h-3" aria-hidden="true" />
                      {activePlan.tier}
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm truncate mt-0.5 text-arv-ink-muted">
                  {userHandle ? `@${userHandle} · ` : ""}
                  {levelSummary.level != null
                    ? `Level ${levelSummary.level} · ${levelSummary.rankTitle || 'Rank unavailable'}`
                    : 'Level unavailable'}
                </p>

                {/* Real Citizen XP Progress Strip */}
                <div className="mt-2.5 flex items-center gap-2.5 max-w-xs">
                  {levelSummary.level != null && levelSummary.progress != null ? (
                    <>
                      <div
                        className={cn(
                          "flex-1 h-1.5 rounded-full overflow-hidden bg-arv-surface-inset"
                        )}
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(levelSummary.progress)}
                        aria-label="Citizen level progress"
                      >
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${Math.min(100, Math.max(4, Math.round(levelSummary.progress)))}%`,
                            background: BRAND_GRADIENT,
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate("/progress")}
                        className="text-[11px] font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        {levelSummary.isMaxLevel ? "Max Tier" : (levelSummary.xpToNext != null ? `${levelSummary.xpToNext.toLocaleString()} XP to next` : "Progress unavailable")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => navigate("/progress")}
                      className="text-[11px] font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:underline whitespace-nowrap cursor-pointer"
                    >
                      {levelSummary.level == null ? "Level unavailable" : "XP progress unavailable"}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Live Coin Wallet & Passport Actions */}
            <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end flex-wrap">
              <button
                type="button"
                onClick={() => navigate("/coins")}
                className={cn(
                  "flex items-center gap-2.5 px-3.5 min-h-[44px] rounded-2xl border transition-all cursor-pointer",
                  "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)]"
                )}
              >
                <Coins className="w-4 h-4 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
                <div className="text-left">
                  <div className="text-[10px] uppercase font-bold tracking-wider text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    Treasury
                  </div>
                  <div className="text-xs sm:text-sm font-black tabular-nums text-[var(--arv-warning)] dark:text-[var(--arv-warning)] leading-none">
                    {formattedCoins} Coins
                  </div>
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-[color-mix(in_srgb,var(--arv-warning)_80%,transparent)]" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => navigate("/passport")}
                className="px-3.5 min-h-[44px] rounded-2xl text-xs font-bold text-onmedia shadow-md hover:opacity-95 transition-opacity cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                Passport
              </button>

              <button
                type="button"
                onClick={() => navigate(activeUid ? `/profile/${activeUid}` : "/profile")}
                className={cn(
                  "px-3.5 min-h-[44px] rounded-2xl text-xs font-bold border transition-colors cursor-pointer",
                  "bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                )}
              >
                Profile
              </button>
            </div>
          </div>
        </motion.section>

        {/* Quick Launcher Studios */}
        <section className="mb-7" aria-label="Quick Launch Studios">
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-xs font-extrabold tracking-wider uppercase flex items-center gap-2 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]">
              <Zap className="w-4 h-4" aria-hidden="true" />
              <span>Nation &amp; Creator Studios</span>
            </h2>
            {levelSummary.rankTitle && (
              <span className="text-xs text-arv-ink-muted">
                {levelSummary.rankTitle} Tier
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {quickLaunchers.map((launcher) => {
              const Icon = launcher.icon;
              return (
                <button
                  type="button"
                  key={launcher.title}
                  onClick={() => navigate(launcher.path)}
                  className={cn(
                    "p-3.5 rounded-2xl border text-left flex flex-col justify-between relative overflow-hidden group cursor-pointer transition-all min-h-[108px]",
                    "bg-arv-surface-raised border-arv-line hover:border-arvdoul-purple/40 hover:bg-[var(--arv-surface-hover)] shadow-sm"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/45 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"
                  />
                  <div className="flex items-start justify-between mb-3">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center text-onmedia shadow-md"
                      style={{
                        background: launcher.useBrandGradient
                          ? BRAND_GRADIENT
                          : launcher.accent,
                      }}
                    >
                      <Icon className="w-5 h-5" aria-hidden="true" />
                    </div>
                    {launcher.badge && (
                      <span
                        className={cn(
                          "text-[10px] font-bold uppercase px-1.5 py-0.5 rounded-md border",
                          "bg-arv-surface-inset text-arv-ink-secondary border-arv-line"
                        )}
                      >
                        {launcher.badge}
                      </span>
                    )}
                  </div>
                  <div>
                    <h3 className="text-xs font-bold line-clamp-1 group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">
                      {launcher.title}
                    </h3>
                    <p className="text-[11px] mt-0.5 line-clamp-1 text-arv-ink-muted">
                      {launcher.desc}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Commonwealth Treasury & Monetization Strip */}
        <section
          aria-label="Coins and Creator Monetization"
          className={cn(
            "mb-7 p-4 sm:p-5 rounded-3xl border",
            blurEnabled && "backdrop-blur",
            "bg-arv-surface-raised border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] shadow-sm",
            blurEnabled && "backdrop-blur"
          )}
        >
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] flex items-center justify-center shrink-0">
                <Coins className="w-6 h-6" aria-hidden="true" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm sm:text-base font-black tracking-tight">
                    Commonwealth Treasury &amp; Revenue
                  </h3>
                  <span className="px-2 py-0.5 rounded-md bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-[10px] font-extrabold uppercase tracking-wider">
                    Sovereign Ledger
                  </span>
                </div>
                <p className="text-xs mt-0.5 text-arv-ink-secondary">
                  Top up ARVDOUL Coins, send creator patronage, and manage payouts.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 w-full md:w-auto">
              <button
                type="button"
                onClick={() => navigate("/coins")}
                className="flex-1 md:flex-initial px-4 min-h-[44px] rounded-xl text-onmedia font-bold text-xs shadow-md hover:opacity-95 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                <Coins className="w-4 h-4" aria-hidden="true" />
                <span>Coin Treasury</span>
              </button>
              <button
                type="button"
                onClick={() => navigate("/subscription")}
                className={cn(
                  "flex-1 md:flex-initial px-3.5 min-h-[44px] rounded-xl text-xs font-bold border transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5",
                  "bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]"
                )}
              >
                <Crown className="w-3.5 h-3.5" aria-hidden="true" />
                {activePlan ? "Manage Plan" : "Go Premium"}
              </button>
              <button
                type="button"
                onClick={() => navigate("/creator-payout")}
                className={cn(
                  "flex-1 md:flex-initial px-3.5 min-h-[44px] rounded-xl text-xs font-bold border transition-colors cursor-pointer",
                  "bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                )}
              >
                Payouts
              </button>
            </div>
          </div>
        </section>

        {/* Search & Category Tabs */}
        <div className="mb-6 space-y-3">
          <div
            role="search"
            className="arv-glass-c flex min-h-[46px] items-center gap-2.5 rounded-2xl px-4 transition-colors focus-within:border-arvdoul-purple/50"
          >
            <Search className="w-4 h-4 shrink-0 text-arv-ink-muted" aria-hidden="true" />
            <input
              aria-label="Search across Arvdoul studios, nation systems & settings"
              aria-keyshortcuts="Escape"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (searchQuery) setSearchQuery('');
                  else e.currentTarget.blur();
                }
              }}
              placeholder="Search Digital Nation systems, studios & settings..."
              className="w-full bg-transparent py-2 text-xs text-arv-ink outline-none placeholder:text-arv-ink-muted sm:text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="min-h-[44px] cursor-pointer px-3 text-xs font-bold text-arv-ink-muted hover:text-arvdoul-purple dark:hover:text-[var(--arv-brand-violet)]"
              >
                Clear
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar" role="tablist" aria-label="Menu categories">
            {categories.map((cat) => {
              const isActive = activeCategory === cat.id;
              return (
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  key={cat.id}
                  onClick={() => setActiveCategory(cat.id)}
                  className={cn(
                    "px-4 min-h-[44px] rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer border",
                    isActive
                      ? "text-onmedia border-transparent shadow-md"
                      : "bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
                  )}
                  style={isActive ? { background: BRAND_GRADIENT } : undefined}
                >
                  <span>{cat.label}</span>
                  <span className={cn(
                    "ml-1.5 text-[10px] tabular-nums",
                    isActive ? "text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]" : "text-arv-ink-muted"
                  )}>
                    {cat.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-1 mb-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-semibold tabular-nums text-arv-ink-muted">
              {filteredItems.length} of {allHubItems.length} systems
            </span>
            {searchQuery && (
              <span className="max-w-[180px] truncate text-[11px] text-arv-ink-muted">
                · “{searchQuery}”
              </span>
            )}
          </div>
          {!isFilteringHub && groupedDirectory.length > 0 && (
            <button
              type="button"
              onClick={handleToggleAllGroups}
              className={cn(
                "min-h-[44px] px-3 rounded-xl text-xs font-bold whitespace-nowrap transition-colors cursor-pointer shrink-0",
                "text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              {allVisibleGroupsOpen ? "Collapse all" : "Expand all"}
            </button>
          )}
        </div>

        {/* Folded Hub Directory Accordions */}
        <div className="space-y-3.5">
          {groupedDirectory.map((group) => {
            const GroupIcon = group.icon;
            const isOpen = isFilteringHub || openGroupSet.has(group.id);
            const panelId = `menu-group-panel-${group.id}`;

            return (
              <section
                key={group.id}
                aria-label={group.title}
                className="arv-glass-c rounded-3xl overflow-hidden transition-colors"
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => {
                    if (!isFilteringHub) toggleMenuGroup(group.id);
                  }}
                  disabled={isFilteringHub}
                  className={cn(
                    "w-full min-h-[64px] px-4 py-3.5 flex items-center justify-between gap-3 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-arvdoul-purple",
                    !isFilteringHub && "cursor-pointer",
                    "hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: `${group.accent}1A`,
                        border: `1px solid ${group.accent}38`,
                        color: group.accent,
                      }}
                    >
                      <GroupIcon className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm sm:text-base font-extrabold tracking-tight truncate text-arv-ink">
                          {group.title}
                        </h3>
                        <span
                          className={cn(
                            "text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-full shrink-0",
                            "bg-arv-surface-inset text-arv-ink-secondary"
                          )}
                        >
                          {group.items.length}
                        </span>
                      </div>
                      <p className="text-xs truncate mt-0.5 text-arv-ink-muted">
                        {group.subtitle}
                      </p>
                    </div>
                  </div>

                  {!isFilteringHub && (
                    <ChevronDown
                      className={cn(
                        "w-5 h-5 shrink-0",
                        motionEnabled && "transition-transform duration-150",
                        isOpen ? "rotate-180" : "rotate-0",
                        "text-arv-ink-muted"
                      )}
                      aria-hidden="true"
                    />
                  )}
                </button>

                {isOpen && (
                  <motion.div
                    id={panelId}
                    variants={motionEnabled ? containerVariants : undefined}
                    initial={motionEnabled ? "hidden" : false}
                    animate="visible"
                    className={cn(
                      "grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 sm:p-4 border-t",
                      "border-arv-line"
                    )}
                  >
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      return (
                        <motion.button
                          type="button"
                          key={item.id}
                          variants={motionEnabled ? itemVariants : undefined}
                          onClick={() => navigate(item.path)}
                          className={cn(
                            "relative overflow-hidden p-3.5 rounded-2xl border flex items-center justify-between gap-3 cursor-pointer group text-left transition-all min-h-[72px]",
                            "bg-arv-surface-raised border-arv-line hover:border-arvdoul-purple/40 hover:bg-[var(--arv-surface-hover)] shadow-xs"
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/35 to-transparent opacity-0 group-hover:opacity-100 transition-opacity"
                          />
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div
                              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 transition-transform group-hover:scale-105"
                              style={{
                                backgroundColor: `${item.color}18`,
                                border: `1px solid ${item.color}38`,
                                color: item.color,
                              }}
                            >
                              <Icon className="w-5 h-5" aria-hidden="true" />
                            </div>

                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <h4 className="text-sm font-bold truncate group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">
                                  {item.label}
                                </h4>
                                {item.badge && (
                                  <span
                                    className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase text-onmedia shrink-0"
                                    style={{ background: BRAND_GRADIENT }}
                                  >
                                    {item.badge}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs truncate mt-0.5 text-arv-ink-muted">
                                {item.description}
                              </p>
                            </div>
                          </div>

                          <ChevronRight
                            className={cn(
                              "w-4 h-4 shrink-0 transition-transform group-hover:translate-x-1",
                              "text-arv-ink-muted group-hover:text-arv-ink"
                            )}
                            aria-hidden="true"
                          />
                        </motion.button>
                      );
                    })}
                  </motion.div>
                )}
              </section>
            );
          })}
        </div>

        {filteredItems.length === 0 && (
          <div className="text-center py-12">
            <Search className="w-10 h-10 text-arv-ink-secondary mx-auto mb-3 opacity-40" aria-hidden="true" />
            <p className="text-sm font-bold text-arv-ink-muted">
              No features or settings matched &ldquo;{searchQuery}&rdquo;
            </p>
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="mt-3 text-xs text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] font-bold hover:underline min-h-[44px] px-4 cursor-pointer"
            >
              Reset Search Filter
            </button>
          </div>
        )}

        {/* Sign Out Card */}
        <div className="mt-8">
          <button
            type="button"
            onClick={() => setShowLogoutConfirm(true)}
            className={cn(
              "w-full p-4 rounded-2xl border flex items-center justify-between transition-colors cursor-pointer min-h-[68px]",
              "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]"
            )}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] flex items-center justify-center shrink-0">
                <LogOut className="w-5 h-5 text-[var(--arv-error)]" aria-hidden="true" />
              </div>
              <div className="text-left">
                <h4 className="text-sm font-bold">Sign Out of Arvdoul</h4>
                <p className="text-xs text-[color-mix(in_srgb,var(--arv-error)_80%,transparent)] dark:text-[color-mix(in_srgb,var(--arv-error)_75%,transparent)]">
                  Securely end the current device session
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 opacity-70" aria-hidden="true" />
          </button>
        </div>

        {/* Footer */}
        <div className="mt-8 text-center">
          <p className="text-xs text-arv-ink-muted">
            Arvdoul Digital Commonwealth
          </p>
        </div>
      </div>

      {/* Sign Out Confirmation Dialog */}
      <Dialog
        isOpen={showLogoutConfirm}
        onClose={() => setShowLogoutConfirm(false)}
        title="Sign Out of Account?"
        size="sm"
      >
        <div className="text-center space-y-5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] flex items-center justify-center text-[var(--arv-error)]">
            <LogOut className="w-6 h-6" aria-hidden="true" />
          </div>
          <p className="text-xs text-arv-ink-secondary">
            You can sign back in anytime with your Arvdoul credentials.
          </p>
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={() => setShowLogoutConfirm(false)}
              className={cn(
                "flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer",
                "bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-bold bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia shadow-md transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
