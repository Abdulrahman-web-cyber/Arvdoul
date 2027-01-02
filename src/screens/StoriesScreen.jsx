// src/screens/StoriesScreen.jsx
//
// Arvdoul Vibes Directory + Fullscreen Accessible Viewer (Part 1 Core Experience):
//   - Creator-grouped Vibes grid with search, category filters, cursor pagination,
//     scroll restoration, offline/cached indicator, and ?archive=open deep link
//   - Fullscreen accessible Viewer powered by shared <VibeRenderer /> (identical 1:1 to Studio Preview)
//   - Real video playback + buffering-aware progress, computed text duration, pause/play,
//     keyboard arrows/space/escape, hold-to-pause, swipe-down close, nearby-only preloading
//   - Safe creator delete confirmation modal, Highlights saver, and Archive memories manager

import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { cn } from '../lib/utils';
import {
  Search, Camera, Calendar, Plus, CheckCircle2, Volume2, VolumeX, Send, X,
  Sparkles, Music, Users, Loader2, Trash2, Share2, Bookmark, RefreshCw,
  MapPin, Link2, AtSign, Timer, HelpCircle, ChevronLeft, ChevronRight,
  ExternalLink, Type, Video, Pause, Play, WifiOff, Shield, Check,
  Gift, Copy, Eye, Heart, Coins, MessageCircle, Award,
  ThumbsUp, Laugh, PartyPopper, HandHeart, Frown, Flower2, Star, Crown, Gem, Rocket,
  Compass, Flag
} from 'lucide-react';
import { getStoryService } from '../services/storyService';
import { getSocialGraphService } from '../services/socialGraphService.js';
import { getMonetizationService } from '../services/monetizationService';
import advertisingService from '../services/advertisingService';
import { pickHandle, deriveHandle, resolveActorName } from '../services/profileReadModel.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { copyToClipboard } from '../utils/shareUtils.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { REPORT_REASONS } from '../utils/videoUtils.js';
import {
  calculateVibeDuration,
  getAudienceMeta,
  isVibeExpired,
  buildVibeDeepLink,
  normalizeVibeReactionKey,
  VIBE_REACTIONS,
  VIBE_DEFAULT_SETTINGS,
} from '../config/vibeContracts.js';
import { VIRTUAL_GIFTS } from '../data/videoData.js';
import { useLayoutChrome, useSuppressBottomNav } from '../context/LayoutChromeContext.jsx';
import ArvdoulLogo from '../components/Shared/ArvdoulLogo';
import ErrorState from '../design-system/ErrorState.jsx';
import { LazyImage } from '../components/Shared/LazyImage';
import VibeRenderer from '../components/vibes/VibeRenderer.jsx';
import VibeArchiveModal from '../components/vibes/VibeArchiveModal.jsx';
import { readWarmStories, writeWarmStories } from '../utils/localContentCache.js';
import { StoriesSkeleton } from '../components/UI/Skeleton.jsx';
import { getAdaptiveTuning, getDeviceCapabilities } from '../utils/deviceCapabilities.js';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const GRID_SCROLL_KEY = 'arvdoul_vibes_grid_scroll';

// Only categories with a real backing model are offered.
const CATEGORY_TABS = [
  { id: 'all', label: 'All' },
  { id: 'discover', label: 'Discover', icon: Compass },
  { id: 'sponsored', label: 'Sponsored', icon: Sparkles },
  { id: 'friends', label: 'Friends' },
  { id: 'following', label: 'Following' },
];

const REACTION_ICON_MAP = {
  like: { Icon: ThumbsUp, colorClass: 'text-[var(--arv-info)]' },
  love: { Icon: Heart, colorClass: 'text-[var(--arv-error)]' },
  laugh: { Icon: Laugh, colorClass: 'text-[var(--arv-warning)]' },
  celebrate: { Icon: PartyPopper, colorClass: 'text-[var(--arv-brand-violet)]' },
  wow: { Icon: Sparkles, colorClass: 'text-[var(--arv-info)]' },
  support: { Icon: HandHeart, colorClass: 'text-[var(--arv-success)]' },
  sad: { Icon: Frown, colorClass: 'text-arv-ink-muted' },
};

const GIFT_ICON_MAP = {
  rose: { Icon: Flower2, colorClass: 'text-[var(--arv-error)]' },
  heart: { Icon: Heart, colorClass: 'text-[var(--arv-brand-violet)]' },
  star: { Icon: Star, colorClass: 'text-[var(--arv-warning)]' },
  crown: { Icon: Crown, colorClass: 'text-[var(--arv-warning)]' },
  diamond: { Icon: Gem, colorClass: 'text-[var(--arv-info)]' },
  rocket: { Icon: Rocket, colorClass: 'text-[var(--arv-info)]' },
  galaxy: { Icon: Sparkles, colorClass: 'text-[var(--arv-brand-violet)]' },
};

function VibeReactionIcon({ reactionKey, className = 'w-5 h-5' }) {
  const norm = normalizeVibeReactionKey(reactionKey) || 'love';
  const entry = REACTION_ICON_MAP[norm] || REACTION_ICON_MAP.love;
  const { Icon, colorClass } = entry;
  return <Icon className={cn(className, colorClass)} aria-hidden="true" />;
}

function VibeGiftIcon({ giftType, className = 'w-6 h-6' }) {
  const entry = GIFT_ICON_MAP[giftType] || { Icon: Gift, colorClass: 'text-[var(--arv-warning)]' };
  const { Icon, colorClass } = entry;
  return <Icon className={cn(className, colorClass)} aria-hidden="true" />;
}

function toMs(val) {
  if (!val) return 0;
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  if (typeof val === 'object' && typeof val.seconds === 'number') return val.seconds * 1000;
  const ms = new Date(val).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function relativeTime(createdAt) {
  if (!createdAt) return null;
  const ms = toMs(createdAt);
  if (!ms) return null;
  const diff = Date.now() - ms;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatCountdown(secondsRemaining) {
  const s = Math.max(0, Math.floor(secondsRemaining));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return [hrs, mins, secs].map((v) => String(v).padStart(2, '0')).join(':');
}

const CountdownSticker = memo(function CountdownSticker({ sticker, stopStageProps }) {
  const data = sticker?.data || {};
  // Freeze the deadline once per sticker. Recomputing `Date.now() + seconds`
  // on every parent render made a sticker without `endsAt` never count down.
  const [endsAt] = useState(() => data.endsAt || (Date.now() + (data.seconds || 0) * 1000));
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const secsLeft = Math.max(0, Math.floor((endsAt - now) / 1000));
  return (
    <div
      {...stopStageProps}
      className="absolute top-28 left-1/2 -translate-x-1/2 z-20 px-4 py-2.5 rounded-2xl bg-black/75 backdrop-blur border border-white/20 text-onmedia text-center shadow-xl"
    >
      <div className="flex items-center justify-center gap-1.5 text-[11px] uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] font-bold">
        <Timer className="w-3.5 h-3.5" aria-hidden="true" />
        <span>{data.title || 'Countdown'}</span>
      </div>
      <p className="text-lg font-black tabular-nums mt-0.5">{formatCountdown(secsLeft)}</p>
    </div>
  );
});

export default function StoriesScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { highlightId: routeHighlightId, storyId: routeStoryId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, loading: authLoading } = useAuth();
  const { theme, resolvedTheme, isDark: ctxIsDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (resolvedTheme === 'dark' || resolvedTheme === 'midnight' || theme === 'dark' || theme === 'midnight');

  // Navigation / Filter / Feed State
  const [activeCategory, setActiveCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [archive, setArchive] = useState({ loading: false, error: null, items: [] });
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedLastDocId, setFeedLastDocId] = useState(null);
  const [feedPublicCursor, setFeedPublicCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Viewer State
  const [activeStoryIndex, setActiveStoryIndex] = useState(null);
  const [activeItemIndex, setActiveItemIndex] = useState(0);
  const storyProgressRef = useRef(0);
  const currentProgressFillRef = useRef(null);
  const updateStoryProgress = useCallback((value) => {
    const next = Math.max(0, Math.min(100, Number(value) || 0));
    storyProgressRef.current = next;
    if (currentProgressFillRef.current) {
      currentProgressFillRef.current.style.width = `${next}%`;
    }
  }, []);
  const [isPaused, setIsPaused] = useState(false);
  const [isVideoBuffering, setIsVideoBuffering] = useState(false);
  const [isHoldingChromeHidden, setIsHoldingChromeHidden] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [questionAnswer, setQuestionAnswer] = useState('');
  const [submittingQuestion, setSubmittingQuestion] = useState(false);
  const [flyingParticles, setFlyingParticles] = useState([]);
  const uidSeed = (() => {
    if (user?.uid) return user.uid;
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null) : null;
    } catch {
      return null;
    }
  })();

  const [initialWarmStories] = useState(() => (uidSeed ? readWarmStories(uidSeed, 'directory') : null));
  const [stories, setStories] = useState(() => (Array.isArray(initialWarmStories) ? initialWarmStories : []));
  const storiesUidRef = useRef(uidSeed || null);
  const [storiesLoading, setStoriesLoading] = useState(() => !Array.isArray(initialWarmStories));
  const [initialFeedSettled, setInitialFeedSettled] = useState(false);
  const [storiesError, setStoriesError] = useState(null);
  const [storiesNonce, setStoriesNonce] = useState(0);
  const [highlightGroup, setHighlightGroup] = useState(null);
  const [deepLinkGroup, setDeepLinkGroup] = useState(null);
  const [archivedPreviewGroup, setArchivedPreviewGroup] = useState(null);

  // Insights / Viewers, Delete, Highlights, Gift Picker & Share Sheets
  const [viewersOpen, setViewersOpen] = useState(false);
  const [viewers, setViewers] = useState({
    loading: false,
    error: null,
    items: [],
    insights: null,
    reactors: [],
    gifts: [],
    replies: [],
    showReactionDetails: true,
    activeTab: 'viewers',
  });
  const [activeCreatorRel, setActiveCreatorRel] = useState(null);
  const [inCloseCircle, setInCloseCircle] = useState(false);
  const [deletingStory, setDeletingStory] = useState(false);
  const [confirmDeleteStory, setConfirmDeleteStory] = useState(false);
  const [poll, setPoll] = useState({ loading: false, data: null, voted: null, error: null });
  const [quiz, setQuiz] = useState({ loading: false, data: null, answered: null, reward: 0, error: null });
  const [emojiSlider, setEmojiSlider] = useState({
    loading: false,
    data: null,
    voted: false,
    draftValue: 65,
    submitting: false,
    error: null,
  });

  const [highlightSheetOpen, setHighlightSheetOpen] = useState(false);
  const [myHighlights, setMyHighlights] = useState([]);
  const [highlightsLoading, setHighlightsLoading] = useState(false);
  const [newHighlightTitle, setNewHighlightTitle] = useState('');
  const [savingHighlight, setSavingHighlight] = useState(false);

  const [giftSheetOpen, setGiftSheetOpen] = useState(false);
  const [giftBalance, setGiftBalance] = useState(null);
  const [loadingGiftBalance, setLoadingGiftBalance] = useState(false);
  const [selectedGiftType, setSelectedGiftType] = useState(VIRTUAL_GIFTS[0]?.type || 'rose');

  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [shareContacts, setShareContacts] = useState([]);
  const [shareContactsError, setShareContactsError] = useState(null);
  const [loadingShareContacts, setLoadingShareContacts] = useState(false);
  const [shareSearch, setShareSearch] = useState('');
  const [selectedShareTargets, setSelectedShareTargets] = useState([]);
  const [sharingVibe, setSharingVibe] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [reportingVibe, setReportingVibe] = useState(false);

  const viewerDialog = useDialogA11y({
    open: activeStoryIndex !== null,
    closeOnEscape: false,
  });
  const viewersDialog = useDialogA11y({
    open: viewersOpen,
    onClose: () => { setViewersOpen(false); setIsPaused(false); },
  });
  const giftDialog = useDialogA11y({
    open: giftSheetOpen,
    onClose: () => { setGiftSheetOpen(false); setIsPaused(false); },
  });
  const shareDialog = useDialogA11y({
    open: shareSheetOpen,
    onClose: () => { setShareSheetOpen(false); setIsPaused(false); },
  });
  const highlightDialog = useDialogA11y({
    open: highlightSheetOpen,
    onClose: () => { setHighlightSheetOpen(false); setIsPaused(false); },
  });
  const reportDialog = useDialogA11y({
    open: reportOpen,
    onClose: () => { setReportOpen(false); setIsPaused(false); },
  });
  useSuppressBottomNav(
    activeStoryIndex !== null ||
    isCalendarOpen ||
    viewersOpen ||
    highlightSheetOpen ||
    giftSheetOpen ||
    shareSheetOpen ||
    reportOpen
  );

  const progressRafRef = useRef(null);
  const lastProgressCommitRef = useRef(0);
  const storyAudioRef = useRef(null);
  const stageVideoRef = useRef(null);
  const viewedIdsRef = useRef(new Set());
  const gestureStartRef = useRef(null);
  const holdTimerRef = useRef(null);
  const preloadedUrlsRef = useRef(new Set());

  // View de-duplication is viewer-scoped. Without this reset, switching
  // accounts on the same device would skip the second viewer's view record for
  // a story the first viewer already opened.
  useEffect(() => {
    viewedIdsRef.current.clear();
  }, [user?.uid]);

  // Online / offline status listener
  useEffect(() => {
    const goOffline = () => setIsOffline(true);
    const goOnline = () => {
      setIsOffline(false);
      setStoriesNonce((n) => n + 1);
    };
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);
    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  // Scroll position save / restore
  useEffect(() => {
    if (storiesLoading) return;
    try {
      const saved = Number(sessionStorage.getItem(GRID_SCROLL_KEY) || 0);
      if (Number.isFinite(saved) && saved > 0) {
        window.scrollTo({ top: saved, behavior: 'auto' });
      }
    } catch (error) { logIgnored('src/screens/StoriesScreen.jsx:282')(error);
      // Ignore storage errors
    }
  }, [storiesLoading]);

  useEffect(() => {
    const writeScroll = () => {
      try {
        sessionStorage.setItem(GRID_SCROLL_KEY, String(window.scrollY || 0));
      } catch (error) { logIgnored('src/screens/StoriesScreen.jsx:293')(error);
        // Ignore storage quota errors
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') writeScroll();
    };
    window.addEventListener('pagehide', writeScroll);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', writeScroll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      writeScroll();
    };
  }, []);

  const mapCreatorGroups = useCallback((groups = [], creators = new Map(), follows = new Map()) => {
    return groups
      .map((g) => {
        const storiesArr = (g.stories || []).filter((st) => !isVibeExpired(st));
        if (!storiesArr.length) return null;
        const first = storiesArr[0];
        const isSponsorGroup = Boolean(first?.isSponsored || g.isSponsored || String(g.userId || '').startsWith('sponsor_'));
        const profile = creators.get(g.userId) || null;
        const edge = follows.get(g.userId) || null;
        const name = resolveActorName(
          [profile?.displayName, profile?.name, first?.authorName, isSponsorGroup ? 'Sponsored Partner' : null],
          g.userId
        );
        const latestMs = Math.max(...storiesArr.map((s) => toMs(s.createdAt)), 0);
        return {
          id: g.userId,
          campaignId: first?.campaignId || g.campaignId || null,
          advertiserId: first?.advertiserId || g.advertiserId || (!String(g.userId || '').startsWith('sponsor_') ? g.userId : null),
          user: {
            id: g.userId,
            name,
            username: isSponsorGroup ? '' : (pickHandle([profile?.username]) || deriveHandle(name) || ''),
            avatar: getSafeAvatarUrl(profile?.photoURL || first?.authorPhoto, name, g.userId),
            verified: Boolean(profile?.isVerified || isSponsorGroup),
            category: isSponsorGroup ? 'Sponsored' : (edge?.isMutualFriend ? 'Friends' : edge?.isFollowing ? 'Following' : 'Discover'),
          },
          hasUnseen: storiesArr.some((s) => !s.seen),
          timeAgo: isSponsorGroup ? 'Sponsored' : relativeTime(first?.createdAt),
          latestMs,
          itemsCount: storiesArr.length,
          activeItemIndex: 0,
          mediaType: first?.type || 'image',
          badgeType: first?.type || 'image',
          mediaUrl: first?.media?.url || first?.content || '',
          coverUrl: first?.mediaEdits?.coverUrl || null,
          backgroundColor: first?.backgroundColor || 'var(--arv-surface-inset)',
          textColor: first?.textColor || '#FFFFFF',
          caption: first?.content || '',
          viewsCount: typeof first?.stats?.views === 'number' ? String(first.stats.views) : null,
          isSponsored: isSponsorGroup,
          ctaText: first?.ctaText || '',
          ctaUrl: first?.ctaUrl || '',
          items: storiesArr.map((st) => ({
            id: st.id,
            campaignId: st.campaignId || null,
            isSponsored: Boolean(st.isSponsored || isSponsorGroup),
            url: st.media?.url || st.content || '',
            type: st.type || 'image',
            caption: st.content || '',
            duration: calculateVibeDuration(st),
            backgroundColor: st.backgroundColor || 'var(--arv-surface-inset)',
            textColor: st.textColor || '#FFFFFF',
            font: st.font || st.textStyle?.font || 'display',
            textStyle: st.textStyle || null,
            mediaEdits: st.mediaEdits || null,
            textOverlays: st.textOverlays || null,
            drawingPaths: st.drawingPaths || null,
            visibility: st.visibility || 'public',
            allowReactions: st.allowReactions !== false && !isSponsorGroup,
            allowComments: st.allowComments !== false && !isSponsorGroup,
            allowReplies: st.allowReplies !== false && !isSponsorGroup,
            allowGifts: st.allowGifts !== false && !isSponsorGroup,
            whoCanReact: st.whoCanReact || (isSponsorGroup ? 'nobody' : 'everyone'),
            whoCanReply: st.whoCanReply || (isSponsorGroup ? 'nobody' : 'everyone'),
            whoCanShare: st.whoCanShare || VIBE_DEFAULT_SETTINGS.whoCanShare,
            whoCanSendGifts: st.whoCanSendGifts || (isSponsorGroup ? 'nobody' : 'everyone'),
            stats: st.stats || null,
            userReaction: normalizeVibeReactionKey(st.userReaction || st.viewerReaction),
            location: st.location || null,
            linkUrl: st.linkUrl || st.ctaUrl || null,
            taggedUsers: st.taggedUsers || [],
            seen: Boolean(st.seen),
            views: typeof st.stats?.views === 'number' ? String(st.stats.views) : null,
            ctaText: st.ctaText || '',
            ctaUrl: st.ctaUrl || '',
            eventData: st.eventData || null,
            music: st.music || null,
            stickers: st.stickers || null,
          })),
        };
      })
      .filter((g) => Boolean(g && g.items.length > 0))
      .sort((a, b) => {
        if (user?.uid) {
          if (a.id === user.uid && b.id !== user.uid) return -1;
          if (b.id === user.uid && a.id !== user.uid) return 1;
        }
        if (a.hasUnseen !== b.hasUnseen) return Number(b.hasUnseen) - Number(a.hasUnseen);
        return b.latestMs - a.latestMs;
      });
  }, [user?.uid]);

  const hydrateCreatorGroups = useCallback(async (groups = []) => {
    if (!groups.length) return [];
    const graph = getSocialGraphService();
    const creatorIds = [
      ...new Set(
        groups
          .map((g) => g.userId)
          .filter((id) => id && !String(id).startsWith('sponsor_'))
      ),
    ];
    let creators = new Map();
    let follows = new Map();
    if (creatorIds.length > 0) {
      try {
        const [profiles, edges] = await Promise.all([
          graph.hydrateProfiles(creatorIds, { viewerId: user?.uid || null }),
          user?.uid ? graph.getEdgeSet(user.uid, creatorIds) : Promise.resolve(new Map()),
        ]);
        creators = new Map(profiles.map((p) => [p.id, p]));
        follows = edges;
      } catch (hydErr) {
        __log.warn('[Vibes] Creator profile hydration partial:', hydErr?.message);
      }
    }

    return mapCreatorGroups(groups, creators, follows);
  }, [user?.uid, mapCreatorGroups]);

  // Load Vibes from storyService (instant cached SWR snapshot + warm cache + live refresh)
  useEffect(() => {
    if (authLoading) return undefined;
    if (!user?.uid) {
      storiesUidRef.current = null;
      setStories([]);
      setStoriesLoading(false);
      setInitialFeedSettled(true);
      setStoriesError(null);
      setFeedHasMore(false);
      setFeedLastDocId(null);
      setFeedPublicCursor(null);
      return undefined;
    }
    // Never show the previous account's directory while this account's live
    // read is in flight.
    if (storiesUidRef.current !== user.uid) {
      storiesUidRef.current = user.uid;
      setStories([]);
      setStoriesLoading(true);
    }
    let cancelled = false;
    const abortController = new AbortController();
    const svc = getStoryService();
    // A refresh starts a new page sequence; a stale cursor would append the
    // previous sequence's next page.
    setFeedHasMore(false);
    setFeedLastDocId(null);
    setFeedPublicCursor(null);
    const warmDirectory = readWarmStories(user.uid, 'directory');
    let hasInstantSnapshot = Array.isArray(warmDirectory) && warmDirectory.length > 0;
    if (hasInstantSnapshot) {
      setStories(warmDirectory);
      setStoriesLoading(false);
    }

    const cachedSnapshot = svc.getCachedFeedSnapshot?.(user.uid, { limit: 24 });
    if (cachedSnapshot?.groups?.length) {
      hasInstantSnapshot = true;
      hydrateCreatorGroups(cachedSnapshot.groups).then((mapped) => {
        if (cancelled) return;
        setStories(mapped);
        setFeedHasMore(Boolean(cachedSnapshot.hasMore));
        setFeedLastDocId(cachedSnapshot.lastDocId || null);
        setFeedPublicCursor(cachedSnapshot.publicCursor || null);
        setStoriesLoading(false);
        writeWarmStories(user.uid, mapped, 'directory');
      });
    }

    const load = async () => {
      try {
        if (!hasInstantSnapshot) setStoriesLoading(true);
        setStoriesError(null);
        const feed = await svc.getStoriesFeed(user.uid, {
          cacheFirst: false,
          limit: 24,
          signal: abortController.signal,
        });
        if (cancelled) return;
        const groups = feed?.groups || [];
        const mapped = await hydrateCreatorGroups(groups);
        if (cancelled) return;

        setStories(mapped);
        setFeedHasMore(Boolean(feed?.hasMore));
        setFeedLastDocId(feed?.lastDocId || null);
        setFeedPublicCursor(feed?.publicCursor || null);
        writeWarmStories(user.uid, mapped, 'directory');
      } catch (err) {
        if (!cancelled && !hasInstantSnapshot) {
          setStoriesError(err?.message || 'Could not load Vibes.');
          setStories([]);
        }
      } finally {
        if (!cancelled) {
          setStoriesLoading(false);
          setInitialFeedSettled(true);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [authLoading, user?.uid, storiesNonce, hydrateCreatorGroups]);

  const handleLoadMoreFeed = async () => {
    if (!user?.uid || !feedHasMore || loadingMore || (!feedLastDocId && !feedPublicCursor)) return;
    setLoadingMore(true);
    try {
      const next = await getStoryService().getStoriesFeed(user.uid, {
        cacheFirst: false,
        limit: 24,
        lastDocId: feedLastDocId,
        publicCursor: feedPublicCursor,
      });
      const mapped = await hydrateCreatorGroups(next?.groups || []);
      setStories((prev) => {
        const byUser = new Map(prev.map((g) => [g.id, g]));
        for (const group of mapped) {
          const current = byUser.get(group.id);
          if (!current) {
            byUser.set(group.id, group);
            continue;
          }
          const seen = new Set((current.items || []).map((s) => s.id));
          const mergedItems = [
            ...(current.items || []),
            ...(group.items || []).filter((s) => !seen.has(s.id)),
          ];
          byUser.set(group.id, {
            ...current,
            ...group,
            items: mergedItems,
            itemsCount: mergedItems.length,
            hasUnseen: mergedItems.some((it) => !it.seen),
            latestMs: Math.max(current.latestMs || 0, group.latestMs || 0),
          });
        }
        const sorted = [...byUser.values()].sort((a, b) => (b.latestMs || 0) - (a.latestMs || 0));
        if (user?.uid) writeWarmStories(user.uid, sorted, 'directory');
        return sorted;
      });
      setFeedHasMore(Boolean(next?.hasMore));
      setFeedLastDocId(next?.lastDocId || null);
      setFeedPublicCursor(next?.cursorExpired ? null : (next?.publicCursor || null));
    } catch (err) {
      toast.error(err?.message || 'Could not load more Vibes.');
    } finally {
      setLoadingMore(false);
    }
  };

  // Highlight deep links: /highlight/:highlightId or /stories?highlight=<id>
  useEffect(() => {
    const targetId = routeHighlightId || searchParams.get('highlight');
    if (!targetId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const storyService = getStoryService();
        const res = await storyService.getHighlightStories(targetId, { limit: 50 });
        if (cancelled || !res?.success || !res.stories?.length) return;
        const items = res.stories.map((st) => ({
          id: st.originalStoryId || st.storyId || st.id,
          url: st.media?.url || st.content || '',
          type: st.type || 'image',
          caption: st.content || '',
          duration: calculateVibeDuration(st),
          backgroundColor: st.backgroundColor || 'var(--arv-surface-inset)',
          textColor: st.textColor || '#FFFFFF',
          font: st.font || st.textStyle?.font || 'display',
          textStyle: st.textStyle || null,
          mediaEdits: st.mediaEdits || null,
          textOverlays: st.textOverlays || null,
          drawingPaths: st.drawingPaths || null,
          visibility: st.visibility || 'public',
          ctaText: st.ctaText || '',
          ctaUrl: st.ctaUrl || '',
          eventData: st.eventData || null,
          music: st.music || null,
          stickers: st.stickers || null,
          isHighlight: true,
        })).filter((st) => st.url || st.type === 'text' || st.type === 'event');
        if (!items.length) return;
        const first = res.stories[0];
        setHighlightGroup({
          id: `highlight_${targetId}`,
          isHighlight: true,
          user: {
            id: first.userId || '',
            name: first.authorName || 'Highlight',
            username: '',
            avatar: getSafeAvatarUrl(first.authorPhoto, first.authorName, first.userId),
            verified: false,
            category: 'Highlight',
          },
          hasUnseen: false,
          timeAgo: null,
          itemsCount: items.length,
          mediaType: items[0].type,
          badgeType: items[0].type,
          mediaUrl: items[0].url,
          backgroundColor: items[0].backgroundColor,
          textColor: items[0].textColor,
          caption: items[0].caption,
          isSponsored: false,
          items,
        });
        setActiveStoryIndex(0);
        setActiveItemIndex(0);
        updateStoryProgress(0);
      } catch (err) {
        if (!cancelled) toast.error(err?.message || 'Highlight could not be opened');
      }
    })();
    return () => { cancelled = true; };
  }, [routeHighlightId, searchParams, updateStoryProgress]);

  const handleOpenArchive = useCallback(async () => {
    setIsCalendarOpen(true);
    if (!user?.uid) return;
    setArchive({ loading: true, error: null, items: [] });
    try {
      const res = await getStoryService().getArchivedStories(user.uid, { limit: 30 });
      const items = Array.isArray(res) ? res : (res?.stories || []);
      setArchive({ loading: false, error: null, items });
    } catch (err) {
      setArchive({ loading: false, error: err?.message || 'Could not load your archive.', items: [] });
    }
  }, [user?.uid]);

  // Open Archive directly if navigated from Settings (?archive=open)
  useEffect(() => {
    if (searchParams.get('archive') === 'open' && user?.uid) {
      handleOpenArchive();
      const next = new URLSearchParams(searchParams);
      next.delete('archive');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams, user?.uid, handleOpenArchive]);

  // Listen to unified TopAppBar controls when TopAppBar owns top chrome
  useEffect(() => {
    const onSearchQuery = (e) => {
      setSearchQuery(typeof e.detail === 'string' ? e.detail : '');
    };
    const onRefresh = () => {
      setStoriesNonce((n) => n + 1);
    };
    const onOpenArchive = () => {
      handleOpenArchive();
    };
    const onVibesUpdated = () => setStoriesNonce((n) => n + 1);
    const onVibesQueueChanged = () => setStoriesNonce((n) => n + 1);
    window.addEventListener('arvdoul:vibes_search_query', onSearchQuery);
    window.addEventListener('arvdoul:vibes_refresh', onRefresh);
    window.addEventListener('arvdoul:vibes_open_archive', onOpenArchive);
    window.addEventListener('arvdoul:vibes_updated', onVibesUpdated);
    window.addEventListener('arvdoul:vibes_queue_changed', onVibesQueueChanged);
    return () => {
      window.removeEventListener('arvdoul:vibes_search_query', onSearchQuery);
      window.removeEventListener('arvdoul:vibes_refresh', onRefresh);
      window.removeEventListener('arvdoul:vibes_open_archive', onOpenArchive);
      window.removeEventListener('arvdoul:vibes_updated', onVibesUpdated);
      window.removeEventListener('arvdoul:vibes_queue_changed', onVibesQueueChanged);
    };
  }, [handleOpenArchive]);

  const filteredStories = useMemo(() => {
    const withHighlight = highlightGroup ? [highlightGroup, ...stories] : stories;
    const withDeepLink = deepLinkGroup && !withHighlight.some((g) => g.id === deepLinkGroup.id)
      ? [deepLinkGroup, ...withHighlight]
      : withHighlight;
    const source = archivedPreviewGroup ? [archivedPreviewGroup, ...withDeepLink] : withDeepLink;
    return source.filter((story) => {
      if (activeCategory === 'sponsored' && !story.isSponsored) return false;
      if (activeCategory === 'discover' && (story.isSponsored || story.user.category !== 'Discover')) return false;
      if (activeCategory === 'friends' && story.user.category !== 'Friends') return false;
      if (activeCategory === 'following' && story.user.category !== 'Following' && story.user.category !== 'Friends') return false;

      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase();
        return (
          story.user.name.toLowerCase().includes(query) ||
          story.user.username.toLowerCase().includes(query) ||
          (story.caption && story.caption.toLowerCase().includes(query))
        );
      }
      return true;
    });
  }, [stories, highlightGroup, deepLinkGroup, archivedPreviewGroup, activeCategory, searchQuery]);

  // Deep link by ?vibeId=<id> or /story/:storyId
  const deepLinkVibeId = routeStoryId || searchParams.get('vibeId');
  const resolvedDeepLinkRef = useRef(null);
  useEffect(() => {
    if (!deepLinkVibeId) {
      resolvedDeepLinkRef.current = null;
      return undefined;
    }
    if (storiesLoading) return undefined;
    if (resolvedDeepLinkRef.current === deepLinkVibeId) return undefined;

    for (let gIdx = 0; gIdx < filteredStories.length; gIdx++) {
      const iIdx = (filteredStories[gIdx].items || []).findIndex((it) => it.id === deepLinkVibeId);
      if (iIdx >= 0) {
        resolvedDeepLinkRef.current = deepLinkVibeId;
        setActiveStoryIndex(gIdx);
        setActiveItemIndex(iIdx);
        updateStoryProgress(0);
        setIsPaused(false);
        return undefined;
      }
    }

    // If the warm cache did not yet contain the deep-linked Vibe, wait for
    // the initial live feed fetch to settle before falling back or clearing ?vibeId=.
    if (!initialFeedSettled) return undefined;

    let cancelled = false;
    resolvedDeepLinkRef.current = deepLinkVibeId;
    (async () => {
      const svc = getStoryService();
      const res = await svc.getStoryByIdForDeepLink?.(deepLinkVibeId, user?.uid);
      if (cancelled) return;
      if (res?.success && res.story) {
        const mapped = await hydrateCreatorGroups([{ userId: res.story.userId, stories: [res.story] }]);
        if (cancelled || !mapped.length) return;
        setDeepLinkGroup(mapped[0]);
        setActiveStoryIndex(0);
        setActiveItemIndex(0);
        updateStoryProgress(0);
        setIsPaused(false);
        return;
      }
      const reasonMessages = {
        expired: 'This Vibe has expired after 24 hours.',
        deleted: 'This Vibe was removed by its creator.',
        restricted: 'You do not have permission to view this Vibe.',
        unauthenticated: 'Please sign in to view this Vibe.',
      };
      toast.info(reasonMessages[res?.unavailableReason] || 'This Vibe is no longer available.');
      if (searchParams.has('vibeId')) {
        const next = new URLSearchParams(searchParams);
        next.delete('vibeId');
        setSearchParams(next, { replace: true });
      }
    })();
    return () => { cancelled = true; };
  }, [deepLinkVibeId, storiesLoading, initialFeedSettled, filteredStories, user?.uid, hydrateCreatorGroups, searchParams, setSearchParams, updateStoryProgress]);

  // Deep link from Home Vibes strip, Profile Vibes ring (?user=), or Notifications: jump directly to a creator's Vibe sequence
  const deepLinkUserId = location.state?.vibeUserId || searchParams.get('user');
  const resolvedDeepLinkUserRef = useRef(null);
  useEffect(() => {
    if (!deepLinkUserId) {
      resolvedDeepLinkUserRef.current = null;
      return undefined;
    }
    const idx = filteredStories.findIndex((s) => s.user?.id === deepLinkUserId);
    const deepLinkKey = `${deepLinkUserId}:${user?.uid || 'anon'}`;
    if (idx >= 0) {
      resolvedDeepLinkUserRef.current = deepLinkKey;
      setDeepLinkGroup(null);
      setActiveStoryIndex(idx);
      setActiveItemIndex(0);
      updateStoryProgress(0);
      setIsPaused(false);
      return undefined;
    }
    if (resolvedDeepLinkUserRef.current === deepLinkKey) return undefined;
    resolvedDeepLinkUserRef.current = deepLinkKey;

    let cancelled = false;
    (async () => {
      try {
        const list = await getStoryService().getUserStories(deepLinkUserId, { viewerId: user?.uid || null });
        if (cancelled || !Array.isArray(list) || list.length === 0) return;
        const mapped = await hydrateCreatorGroups([{ userId: deepLinkUserId, stories: list }]);
        if (cancelled || !mapped.length) return;
        setDeepLinkGroup(mapped[0]);
        setActiveStoryIndex(0);
        setActiveItemIndex(0);
        updateStoryProgress(0);
        setIsPaused(false);
      } catch (error) { logIgnored('src/screens/StoriesScreen.jsx:785')(error);
        /* ignore deep-link user fetch failures */
      }
    })();
    return () => { cancelled = true; };
  }, [deepLinkUserId, filteredStories, user?.uid, hydrateCreatorGroups, updateStoryProgress]);

  const handleOpenStory = (index) => {
    setArchivedPreviewGroup(null);
    setActiveStoryIndex(index);
    setActiveItemIndex(0);
    updateStoryProgress(0);
    setIsPaused(false);
    setQuestionAnswer('');
  };

  const handleCloseStory = useCallback(() => {
    if (location.state?.vibeUserId) {
      navigate(location.pathname, { replace: true, state: null });
    } else if (routeStoryId || routeHighlightId) {
      navigate('/stories', { replace: true });
    } else if (searchParams.has('vibeId') || searchParams.has('highlight')) {
      const next = new URLSearchParams(searchParams);
      next.delete('vibeId');
      next.delete('highlight');
      setSearchParams(next, { replace: true });
    }
    setDeepLinkGroup(null);
    setHighlightGroup(null);
    setArchivedPreviewGroup(null);
    setActiveStoryIndex(null);
    setActiveItemIndex(0);
    updateStoryProgress(0);
    setViewersOpen(false);
    setHighlightSheetOpen(false);
    setGiftSheetOpen(false);
    setShareSheetOpen(false);
    setConfirmDeleteStory(false);
    setIsPaused(false);
    setIsVideoBuffering(false);
    setIsHoldingChromeHidden(false);
    if (progressRafRef.current) {
      cancelAnimationFrame(progressRafRef.current);
    }
  }, [location.pathname, location.state?.vibeUserId, navigate, routeHighlightId, routeStoryId, searchParams, setSearchParams, updateStoryProgress]);

  const currentStory = activeStoryIndex !== null ? filteredStories[activeStoryIndex] : null;
  const currentItem = currentStory?.items?.[activeItemIndex] || currentStory?.items?.[0];
  const isOwnStory = Boolean(user?.uid && currentStory?.user?.id === user.uid);
  const activeCreatorId = currentStory?.user?.id || currentStory?.userId || null;

  useEffect(() => {
    if (!user?.uid || !activeCreatorId || activeCreatorId === user.uid || String(activeCreatorId).startsWith('sponsor_')) {
      setActiveCreatorRel(null);
      setInCloseCircle(false);
      return;
    }
    let cancelled = false;
    const graphSvc = getSocialGraphService();
    const storySvc = getStoryService();
    Promise.all([
      typeof graphSvc?.getRelationship === 'function'
        ? graphSvc.getRelationship(user.uid, activeCreatorId).catch(() => null)
        : Promise.resolve(null),
      typeof storySvc?.isInCloseCircle === 'function'
        ? storySvc.isInCloseCircle(activeCreatorId, user.uid).catch(() => false)
        : Promise.resolve(false),
    ]).then(([rel, isMember]) => {
      if (!cancelled) {
        setActiveCreatorRel(rel || null);
        setInCloseCircle(Boolean(isMember));
      }
    });
    return () => { cancelled = true; };
  }, [user?.uid, activeCreatorId]);

  const viewerSatisfiesPolicy = useCallback((policy, item) => {
    if (isOwnStory) return true;
    const p = String(policy || 'everyone').toLowerCase();
    if (p === 'nobody' || p === 'off' || p === 'private') return false;
    if (p === 'everyone' || p === 'public') return true;
    if (p === 'selected') {
      return Array.isArray(item?.selectedUserIds) && Boolean(user?.uid) && item.selectedUserIds.includes(user.uid);
    }
    if (p === 'followers') {
      return Boolean(activeCreatorRel?.isFollowing ?? currentStory?.user?.isFollowing);
    }
    if (p === 'connections') {
      return Boolean(
        activeCreatorRel?.isMutualFriend ||
        (activeCreatorRel?.isFollowing && activeCreatorRel?.isFollower) ||
        currentStory?.user?.isFriend
      );
    }
    if (p === 'close_circle') {
      return Boolean(inCloseCircle);
    }
    return true;
  }, [isOwnStory, user?.uid, activeCreatorRel, inCloseCircle, currentStory?.user?.isFollowing, currentStory?.user?.isFriend]);

  const isReadOnlySnapshot = Boolean(
    archivedPreviewGroup ||
    highlightGroup ||
    currentStory?.isHighlight ||
    currentItem?.isHighlight ||
    currentItem?.isArchived
  );
  const canReactToCurrent = !isReadOnlySnapshot && currentItem?.allowReactions !== false && viewerSatisfiesPolicy(currentItem?.whoCanReact, currentItem);
  const canReplyToCurrent = !isOwnStory && !isReadOnlySnapshot && currentItem?.allowReplies !== false && currentItem?.allowComments !== false && viewerSatisfiesPolicy(currentItem?.whoCanReply, currentItem);
  const canShareCurrent = !archivedPreviewGroup && currentItem?.visibility !== 'private' && viewerSatisfiesPolicy(currentItem?.whoCanShare, currentItem);
  const canGiftCurrent = !isOwnStory && !isReadOnlySnapshot && currentItem?.allowGifts !== false && viewerSatisfiesPolicy(currentItem?.whoCanSendGifts, currentItem);
  const effectivePaused = isPaused || viewersOpen || highlightSheetOpen || giftSheetOpen || shareSheetOpen || reportOpen || confirmDeleteStory;
  const pollSticker = (currentItem?.stickers || []).find((s) => s.type === 'poll' && s.data?.pollId) || null;
  const quizSticker = (currentItem?.stickers || []).find((s) => s.type === 'quiz' && (s.data?.quizId || s.data?.id)) || null;
  const emojiSliderSticker = (currentItem?.stickers || []).find((s) => (s.type === 'emoji_slider' || s.type === 'slider') && (s.data?.sliderId || s.data?.id)) || null;
  const questionSticker = (currentItem?.stickers || []).find((s) => s.type === 'question' && s.data?.prompt) || null;
  const countdownSticker = (currentItem?.stickers || []).find((s) => s.type === 'countdown' && s.data?.seconds) || null;
  const mentionSticker = (currentItem?.stickers || []).find((s) => s.type === 'mention' && s.data?.handle) || null;
  const locationSticker = (currentItem?.stickers || []).find((s) => s.type === 'location' && s.data?.name) || null;
  const gifSticker = (currentItem?.stickers || []).find((s) => s.type === 'gif' && s.data?.url) || null;
  const linkSticker = (currentItem?.stickers || []).find((s) => s.type === 'link' && s.data?.url) || null;
  const activeLocationText = currentItem?.location || locationSticker?.data?.name || null;
  const rawActiveLink = currentItem?.linkUrl || currentItem?.ctaUrl || linkSticker?.data?.url || null;
  const activeLinkUrl = rawActiveLink && /^https?:\/\//i.test(String(rawActiveLink).trim())
    ? String(rawActiveLink).trim()
    : null;

  // Nearby preloading ONLY (next 1-2 slides' images; skipped on Save-Data / Lite Mode / poor network)
  useEffect(() => {
    if (activeStoryIndex === null || !currentStory) return;
    const tuning = getAdaptiveTuning();
    const caps = getDeviceCapabilities();
    if (tuning.isLiteMode || caps.saveData || caps.networkQuality === 'poor') return;

    const candidates = [];
    const items = currentStory.items || [];
    if (items[activeItemIndex + 1]) candidates.push(items[activeItemIndex + 1]);
    if (items[activeItemIndex + 2]) candidates.push(items[activeItemIndex + 2]);
    else if (filteredStories[activeStoryIndex + 1]?.items?.[0]) {
      candidates.push(filteredStories[activeStoryIndex + 1].items[0]);
    }
    for (const slide of candidates.slice(0, 2)) {
      if (slide?.type === 'image' && slide.url && !preloadedUrlsRef.current.has(slide.url)) {
        if (preloadedUrlsRef.current.size >= 30) {
          const oldestUrl = preloadedUrlsRef.current.values().next().value;
          if (oldestUrl) preloadedUrlsRef.current.delete(oldestUrl);
        }
        preloadedUrlsRef.current.add(slide.url);
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.src = slide.url;
      }
    }
  }, [activeStoryIndex, activeItemIndex, currentStory, filteredStories]);

  // Report view & mark item seen in state once per opened active item
  useEffect(() => {
    const storyId = currentItem?.id;
    if (activeStoryIndex === null || !storyId || !user?.uid || isReadOnlySnapshot) return;
    if (viewedIdsRef.current.has(storyId)) return;
    viewedIdsRef.current.add(storyId);

    setStories((prev) => {
      const next = prev.map((g) => {
        if (g.id !== currentStory?.id) return g;
        const items = (g.items || []).map((it) => (it.id === storyId ? { ...it, seen: true } : it));
        return { ...g, items, hasUnseen: items.some((it) => !it.seen) };
      });
      if (user?.uid) writeWarmStories(user.uid, next, 'directory');
      return next;
    });

    const isSponsoredItem = Boolean(currentItem?.isSponsored || currentStory?.isSponsored);
    const campaignId = currentItem?.campaignId || currentStory?.campaignId;
    if (isSponsoredItem) {
      try {
        localStorage.setItem(`lastAdImpression_${user.uid}`, String(Date.now()));
      } catch (error) { logIgnored('src/screens/StoriesScreen.jsx:962')(error);
        /* ignore storage quota */
      }
      if (campaignId) {
        advertisingService
          .recordAdDeliveryEvent({
            campaignId,
            eventType: 'impression',
            placement: 'stories',
          })
          .catch((err) => __log.warn('[Vibes] sponsored campaign impression failed:', err?.message));
      } else {
        getMonetizationService()
          .recordAdImpression(storyId, 'stories')
          .catch((err) => __log.warn('[Vibes] sponsored story impression failed:', err?.message));
      }
      if (String(storyId).startsWith('camp_')) return;
    }

    getStoryService()
      .reportStoryView(storyId, user.uid)
      .catch((err) => __log.warn('[Vibes] view report failed:', err?.message || err));
  }, [activeStoryIndex, currentItem?.id, currentItem?.isSponsored, currentItem?.campaignId, currentStory?.id, currentStory?.isSponsored, currentStory?.campaignId, user?.uid, isReadOnlySnapshot]);

  // Advance / Reverse helpers
  const advanceItemOrGroup = useCallback(() => {
    if (activeItemIndex + 1 < (currentStory?.items?.length || 1)) {
      setActiveItemIndex((i) => i + 1);
      updateStoryProgress(0);
      return;
    }
    if (activeStoryIndex + 1 < filteredStories.length) {
      setActiveStoryIndex((s) => s + 1);
      setActiveItemIndex(0);
      updateStoryProgress(0);
      return;
    }
    handleCloseStory();
  }, [activeItemIndex, activeStoryIndex, currentStory?.items?.length, filteredStories.length, handleCloseStory, updateStoryProgress]);

  const retreatItemOrGroup = useCallback(() => {
    if (activeItemIndex > 0) {
      setActiveItemIndex((i) => i - 1);
      updateStoryProgress(0);
      return;
    }
    if (activeStoryIndex > 0) {
      setActiveStoryIndex((s) => s - 1);
      const prev = filteredStories[activeStoryIndex - 1];
      setActiveItemIndex((prev?.items?.length || 1) - 1);
      updateStoryProgress(0);
    } else {
      updateStoryProgress(0);
    }
  }, [activeItemIndex, activeStoryIndex, filteredStories, updateStoryProgress]);

  const handleNextGroup = useCallback(() => {
    if (activeStoryIndex + 1 < filteredStories.length) {
      setActiveStoryIndex((s) => s + 1);
      setActiveItemIndex(0);
      updateStoryProgress(0);
    } else {
      handleCloseStory();
    }
  }, [activeStoryIndex, filteredStories.length, handleCloseStory, updateStoryProgress]);

  const handlePrevGroup = useCallback(() => {
    if (activeStoryIndex > 0) {
      setActiveStoryIndex((s) => s - 1);
      setActiveItemIndex(0);
      updateStoryProgress(0);
    }
  }, [activeStoryIndex, updateStoryProgress]);

  const handleDeleteStory = async () => {
    const storyId = currentItem?.id;
    if (!storyId || deletingStory) return;
    setDeletingStory(true);
    try {
      await getStoryService().deleteStory(storyId);
      setStories((prev) => prev
        .map((g) => (g.id !== currentStory?.id ? g : { ...g, items: (g.items || []).filter((it) => it.id !== storyId) }))
        .filter((g) => (g.items || []).length > 0));
      toast.success('Vibe deleted.');
      const remaining = (currentStory?.items || []).filter((it) => it.id !== storyId);
      if (remaining.length === 0) {
        handleCloseStory();
      } else {
        setActiveItemIndex((i) => Math.min(i, remaining.length - 1));
        updateStoryProgress(0);
      }
    } catch (err) {
      toast.error(err?.message || 'Could not delete this Vibe.');
    } finally {
      setDeletingStory(false);
    }
  };

  const handleDeleteArchivedItem = async (storyId) => {
    try {
      await getStoryService().deleteArchivedStory(storyId);
      setArchive((prev) => ({
        ...prev,
        items: (prev.items || []).filter((it) => (it.storyId || it.id) !== storyId),
      }));
      toast.success('Archived Vibe deleted.');
    } catch (err) {
      toast.error(err?.message || 'Could not delete archived Vibe.');
    }
  };

  const handlePreviewArchivedItem = (st) => {
    const id = st.storyId || st.id;
    setIsCalendarOpen(false);
    setArchivedPreviewGroup({
      id: `archive_${id}`,
      user: {
        id: user?.uid || '',
        name: user?.displayName || 'Your Archive',
        username: user?.username || '',
        avatar: getSafeAvatarUrl(user?.photoURL, user?.displayName || 'You', user?.uid),
        verified: Boolean(user?.isVerified),
        category: 'Archive',
      },
      hasUnseen: false,
      timeAgo: relativeTime(st.createdAt || st.archivedAt),
      itemsCount: 1,
      mediaType: st.type || 'image',
      badgeType: st.type || 'image',
      mediaUrl: st.media?.url || st.mediaUrl || st.content || '',
      isSponsored: false,
      items: [
        {
          id,
          url: st.media?.url || st.mediaUrl || st.content || '',
          type: st.type || 'image',
          caption: st.content || '',
          duration: calculateVibeDuration(st),
          backgroundColor: st.backgroundColor || 'var(--arv-surface-inset)',
          textColor: st.textColor || '#FFFFFF',
          font: st.font || st.textStyle?.font || 'display',
          textStyle: st.textStyle || null,
          mediaEdits: st.mediaEdits || null,
          textOverlays: st.textOverlays || null,
          drawingPaths: st.drawingPaths || null,
          visibility: st.visibility || 'private',
          ctaText: st.ctaText || '',
          ctaUrl: st.ctaUrl || '',
          eventData: st.eventData || null,
          music: st.music || null,
          stickers: st.stickers || null,
          seen: true,
          isArchived: true,
        },
      ],
    });
    setActiveStoryIndex(0);
    setActiveItemIndex(0);
    updateStoryProgress(0);
    setIsPaused(false);
  };

  const handleOpenViewers = async () => {
    const storyId = currentItem?.id;
    if (!storyId) return;
    setIsPaused(true);
    setViewersOpen(true);
    setViewers({
      loading: true,
      error: null,
      items: [],
      insights: currentItem?.stats || null,
      reactors: [],
      gifts: [],
      replies: [],
      showReactionDetails: true,
      activeTab: 'viewers',
    });
    try {
      const res = await getStoryService().getStoryViewers(storyId, { limit: 100 });
      const items = (res?.viewers || []).map((v) => {
        const p = v.profile || {};
        const name = resolveActorName([p.displayName, p.name], p.id || p.uid || v.userId);
        return {
          userId: v.userId,
          name,
          handle: pickHandle([p.username]) || deriveHandle(name),
          avatar: getSafeAvatarUrl(p.photoURL, name, v.userId),
          completed: Boolean(v.completed),
        };
      });
      const reactors = (res?.reactors || []).map((r) => {
        const name = resolveActorName([r.displayName], r.userId);
        return {
          userId: r.userId,
          name,
          handle: pickHandle([r.username]) || deriveHandle(name),
          avatar: getSafeAvatarUrl(r.photoURL, name, r.userId),
          reaction: normalizeVibeReactionKey(r.reaction) || 'love',
        };
      });
      const gifts = (res?.gifts || []).map((g) => {
        const name = resolveActorName([g.displayName], g.senderId);
        return {
          id: g.id,
          senderId: g.senderId,
          name,
          avatar: getSafeAvatarUrl(g.photoURL, name, g.senderId),
          giftType: g.giftType,
          coins: Number(g.coins) || 0,
        };
      });
      const replies = (res?.replies || []).map((rep) => {
        const name = resolveActorName([rep.displayName], rep.userId);
        return {
          id: rep.id,
          userId: rep.userId,
          name,
          handle: pickHandle([rep.username]) || deriveHandle(name),
          avatar: getSafeAvatarUrl(rep.photoURL, name, rep.userId),
          text: rep.text || '',
          conversationId: rep.conversationId || null,
          createdAtMs: rep.createdAtMs || null,
        };
      });
      setViewers({
        loading: false,
        error: null,
        items,
        insights: res?.insights || currentItem?.stats || null,
        reactors,
        gifts,
        replies,
        showReactionDetails: res?.showReactionDetails !== false,
        activeTab: 'viewers',
      });
    } catch (err) {
      setViewers((prev) => ({
        ...prev,
        loading: false,
        error: err?.message || 'Could not load viewers.',
        items: [],
      }));
    }
  };

  const handleOpenHighlightSheet = async () => {
    if (!user?.uid || !currentItem?.id) return;
    setIsPaused(true);
    setHighlightSheetOpen(true);
    setHighlightsLoading(true);
    try {
      const res = await getStoryService().getHighlights(user.uid, { limit: 30 });
      setMyHighlights(res?.highlights || []);
    } catch (err) {
      toast.error(err?.message || 'Could not load highlights.');
    } finally {
      setHighlightsLoading(false);
    }
  };

  const handleSaveToExistingHighlight = async (highlightId) => {
    if (!currentItem?.id || savingHighlight) return;
    setSavingHighlight(true);
    try {
      await getStoryService().addToHighlight(highlightId, currentItem.id);
      toast.success('Added to Highlight');
      setHighlightSheetOpen(false);
      setIsPaused(false);
    } catch (err) {
      toast.error(err?.message || 'Could not save Vibe to Highlight.');
    } finally {
      setSavingHighlight(false);
    }
  };

  const handleCreateAndSaveHighlight = async (e) => {
    e.preventDefault();
    const title = newHighlightTitle.trim();
    if (!title || !user?.uid || !currentItem?.id || savingHighlight) return;
    setSavingHighlight(true);
    try {
      await getStoryService().createHighlight(user.uid, title, [currentItem.id]);
      setNewHighlightTitle('');
      toast.success(`Saved to "${title}" Highlight`);
      setHighlightSheetOpen(false);
      setIsPaused(false);
    } catch (err) {
      toast.error(err?.message || 'Could not create Highlight.');
    } finally {
      setSavingHighlight(false);
    }
  };

  const handleOpenShareSheet = async () => {
    if (!currentItem?.id) return;
    if (!canShareCurrent) {
      toast.info('Sharing is turned off for this Vibe.');
      return;
    }
    setIsPaused(true);
    setShareSheetOpen(true);
    setSelectedShareTargets([]);
    setShareSearch('');
    setShareContactsError(null);
    if (!user?.uid) return;
    setLoadingShareContacts(true);
    try {
      const { messagesService } = await import('../services/messagesService');
      const convs = await messagesService.getUserConversations?.(user.uid);
      const list = Array.isArray(convs) ? convs : (convs?.conversations || []);
      setShareContacts(
        list
          .filter((c) => c?.id)
          .slice(0, 25)
          .map((c) => ({
            id: c.id,
            title: c.name || c.title || c.otherUser?.displayName || c.otherUser?.username || 'Chat',
            avatar: c.avatar || c.otherUser?.photoURL || null,
          }))
      );
    } catch (err) {
      __log.warn('[Vibes] Failed to load share contacts:', err?.message);
      setShareContactsError(err?.message || 'Could not load your direct chats.');
      setShareContacts([]);
    } finally {
      setLoadingShareContacts(false);
    }
  };

  const handleOpenReport = useCallback(() => {
    if (!currentItem?.id || isOwnStory || String(currentItem.id).startsWith('camp_')) return;
    setReportReason('');
    setReportOpen(true);
    setIsPaused(true);
  }, [currentItem?.id, isOwnStory]);

  const handleSubmitVibeReport = useCallback(async () => {
    if (!currentItem?.id || !reportReason || reportingVibe) return;
    setReportingVibe(true);
    try {
      await getStoryService().reportStory(currentItem.id, reportReason);
      toast.success('Report submitted. Thank you for keeping Vibes safe.');
      setReportOpen(false);
      setIsPaused(false);
    } catch (err) {
      toast.error(err?.message || 'Could not submit the report.');
    } finally {
      setReportingVibe(false);
    }
  }, [currentItem?.id, reportReason, reportingVibe]);

  const handleShareViaLink = async (useNative = false) => {
    if (!currentItem?.id) return;
    const shareUrl = `${window.location.origin}${buildVibeDeepLink(currentItem.id)}`;
    try {
      if (useNative && navigator.share) {
        await navigator.share({
          title: `${resolveActorName(
            [currentStory?.user?.name, currentStory?.user?.displayName, currentStory?.user?.username],
            currentStory?.user?.id || currentStory?.user?.uid
          )} on Arvdoul Vibes`,
          text: currentItem?.caption || 'Check out this Vibe on Arvdoul',
          url: shareUrl,
        });
      } else {
        await copyToClipboard(shareUrl);
        toast.success('Vibe link copied');
      }
      await getStoryService()
        .shareVibe(currentItem.id, { mode: 'link' })
        .catch(() => null);
      setShareSheetOpen(false);
      setIsPaused(false);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        toast.error('Could not share Vibe.');
      }
    }
  };

  const handleSendDirectShare = async () => {
    if (!currentItem?.id || !selectedShareTargets.length || sharingVibe) return;
    setSharingVibe(true);
    try {
      await getStoryService().shareVibe(currentItem.id, {
        mode: 'direct',
        conversationIds: selectedShareTargets,
      });
      toast.success(`Shared to ${selectedShareTargets.length} chat${selectedShareTargets.length > 1 ? 's' : ''}`);
      setShareSheetOpen(false);
      setIsPaused(false);
    } catch (err) {
      toast.error(err?.message || 'Could not send Vibe to chat.');
    } finally {
      setSharingVibe(false);
    }
  };

  // Load current item's poll
  const currentPollSticker = (currentItem?.stickers || []).find((s) => s.type === 'poll' && s.data?.pollId);
  const currentPollId = currentPollSticker?.data?.pollId || null;
  useEffect(() => {
    if (!currentPollId || !currentItem?.id || !user?.uid || isReadOnlySnapshot) {
      setPoll({ loading: false, data: null, voted: null, error: null });
      return;
    }
    let cancelled = false;
    setPoll({ loading: true, data: null, voted: null, error: null });
    getStoryService()
      .getPoll(currentItem.id, currentPollId)
      .then((res) => {
        if (cancelled) return;
        setPoll({ loading: false, data: res?.poll || null, voted: res?.voted ?? null, error: null });
      })
      .catch((err) => {
        if (!cancelled) setPoll({ loading: false, data: null, voted: null, error: err?.message || 'Could not load the poll.' });
      });
    return () => { cancelled = true; };
  }, [currentItem?.id, currentPollId, user?.uid, isReadOnlySnapshot]);

  const handleVotePoll = async (optionIndex) => {
    if (!poll.data || poll.voted !== null || !currentItem?.id || poll.data.id == null) return;
    const pollId = poll.data.id;
    setPoll((p) => {
      const votes = [...(p.data.votes || [])];
      votes[optionIndex] = (votes[optionIndex] || 0) + 1;
      return { ...p, data: { ...p.data, votes }, voted: optionIndex };
    });
    try {
      await getStoryService().voteOnPoll(currentItem.id, pollId, optionIndex);
    } catch (err) {
      toast.error(err?.message || 'Could not record your vote.');
      const res = await getStoryService().getPoll(currentItem.id, pollId).catch(() => null);
      if (res) setPoll({ loading: false, data: res.poll, voted: res.voted, error: null });
    }
  };

  // Load current item's quiz
  const currentQuizId = quizSticker?.data?.quizId || quizSticker?.data?.id || null;
  useEffect(() => {
    if (!currentQuizId || !currentItem?.id || !user?.uid || isReadOnlySnapshot) {
      setQuiz({ loading: false, data: null, answered: null, reward: 0, error: null });
      return;
    }
    let cancelled = false;
    setQuiz({ loading: true, data: null, answered: null, reward: 0, error: null });
    getStoryService()
      .getQuiz(currentItem.id, currentQuizId)
      .then((res) => {
        if (cancelled) return;
        setQuiz({ loading: false, data: res?.quiz || null, answered: res?.answered ?? null, reward: 0, error: null });
      })
      .catch((err) => {
        if (!cancelled) setQuiz({ loading: false, data: null, answered: null, reward: 0, error: err?.message || 'Could not load the quiz.' });
      });
    return () => { cancelled = true; };
  }, [currentItem?.id, currentQuizId, user?.uid, isReadOnlySnapshot]);

  const handleAnswerQuiz = async (optionIndex) => {
    if (!quiz.data || quiz.answered !== null || !currentItem?.id || quiz.data.id == null) return;
    const quizId = quiz.data.id;
    // The answer key is not returned until the server records the answer.
    const optimisticCorrect = quiz.data.correctOption == null ? null : quiz.data.correctOption === optionIndex;
    setQuiz((q) => {
      const nextAnswers = { ...(q.data.answers || {}), [optionIndex]: (Number(q.data.answers?.[optionIndex]) || 0) + 1 };
      return {
        ...q,
        data: { ...q.data, answers: nextAnswers },
        answered: { option: optionIndex, isCorrect: optimisticCorrect },
      };
    });
    try {
      const res = await getStoryService().answerQuiz(currentItem.id, quizId, optionIndex);
      if (res?.success) {
        setQuiz((q) => ({
          ...q,
          data: q.data ? { ...q.data, answers: res.answers || q.data.answers, correctOption: res.correctOption ?? q.data.correctOption } : q.data,
          answered: { option: optionIndex, isCorrect: res.isCorrect == null ? null : Boolean(res.isCorrect) },
          reward: Number(res.reward) || 0,
        }));
      }
    } catch (err) {
      toast.error(err?.message || 'Could not record your quiz answer.');
      const res = await getStoryService().getQuiz(currentItem.id, quizId).catch(() => null);
      if (res) setQuiz({ loading: false, data: res.quiz, answered: res.answered, reward: 0, error: null });
    }
  };

  // Load current item's emoji slider
  const currentSliderId = emojiSliderSticker?.data?.sliderId || emojiSliderSticker?.data?.id || null;
  useEffect(() => {
    if (!currentSliderId || !currentItem?.id || !user?.uid || isReadOnlySnapshot) {
      setEmojiSlider({ loading: false, data: null, voted: false, draftValue: 65, submitting: false, error: null });
      return;
    }
    let cancelled = false;
    setEmojiSlider({ loading: true, data: null, voted: false, draftValue: 65, submitting: false, error: null });
    getStoryService()
      .getEmojiSlider(currentItem.id, currentSliderId)
      .then((res) => {
        if (cancelled) return;
        const avg = Math.round(Number(res?.slider?.average) || 65);
        setEmojiSlider({
          loading: false,
          data: res?.slider || null,
          voted: Boolean(res?.voted),
          draftValue: res?.voted ? avg : 65,
          submitting: false,
          error: null,
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setEmojiSlider((s) => ({ ...s, loading: false, data: null, error: err?.message || 'Could not load slider.' }));
        }
      });
    return () => { cancelled = true; };
  }, [currentItem?.id, currentSliderId, user?.uid, isReadOnlySnapshot]);

  const handleSubmitEmojiSlider = async () => {
    if (!emojiSlider.data || emojiSlider.voted || emojiSlider.submitting || !currentItem?.id || !emojiSlider.data.id) return;
    const sliderId = emojiSlider.data.id;
    const submittedVal = Math.max(0, Math.min(100, Number(emojiSlider.draftValue) || 0));
    setEmojiSlider((s) => ({ ...s, submitting: true }));
    try {
      const res = await getStoryService().recordEmojiSlider(currentItem.id, sliderId, submittedVal);
      setEmojiSlider((s) => ({
        ...s,
        submitting: false,
        voted: true,
        data: s.data
          ? {
              ...s.data,
              sum: res?.sum ?? ((s.data.sum || 0) + submittedVal),
              count: res?.count ?? ((s.data.count || 0) + 1),
              average: res?.average ?? submittedVal,
            }
          : s.data,
      }));
    } catch (err) {
      toast.error(err?.message || 'Could not submit slider rating.');
      const res = await getStoryService().getEmojiSlider(currentItem.id, sliderId).catch(() => null);
      if (res) {
        setEmojiSlider((s) => ({ ...s, submitting: false, loading: false, data: res.slider, voted: res.voted }));
      } else {
        setEmojiSlider((s) => ({ ...s, submitting: false }));
      }
    }
  };

  // Smooth RAF playback clock for non-video slides (videos drive progress via VibeRenderer onVideoProgress)
  useEffect(() => {
    if (activeStoryIndex === null || !currentStory || effectivePaused || isVideoBuffering) {
      if (progressRafRef.current) cancelAnimationFrame(progressRafRef.current);
      return undefined;
    }
    if (currentItem?.type === 'video' || currentItem?.type === 'audio') {
      // Video and standalone audio Vibes drive duration and progress via VibeRenderer telemetry
      return undefined;
    }

    const durationMs = Math.max(3000, (currentItem?.duration || calculateVibeDuration(currentItem)) * 1000);
    let lastTs = performance.now();
    let elapsedMs = (storyProgressRef.current / 100) * durationMs;

    const tick = (now) => {
      const delta = Math.max(0, Math.min(100, now - lastTs));
      lastTs = now;
      elapsedMs += delta;
      const pct = Math.min(100, (elapsedMs / durationMs) * 100);
      // The progress bar only needs to move ~10 times a second. Writing state
      // every animation frame re-rendered this entire screen at 60 fps (N1001).
      if (pct >= 100 || now - lastProgressCommitRef.current >= 100) {
        lastProgressCommitRef.current = now;
        updateStoryProgress(pct);
      }
      if (pct >= 100) {
        updateStoryProgress(100);
        if (currentItem?.id && !isReadOnlySnapshot && !currentItem?.isSponsored && !String(currentItem.id).startsWith('camp_')) {
          getStoryService().reportStoryCompletion(currentItem.id).catch((e) => {
            __log.warn('[Vibes] completion not reported:', e?.message);
          });
        }
        advanceItemOrGroup();
        return;
      }
      progressRafRef.current = requestAnimationFrame(tick);
    };

    progressRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (progressRafRef.current) cancelAnimationFrame(progressRafRef.current);
    };
    // Intentionally depend on slide change / pause / buffering, not storyProgress itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStoryIndex, activeItemIndex, effectivePaused, isVideoBuffering, currentStory?.id, currentItem?.id, currentItem?.type, isReadOnlySnapshot, advanceItemOrGroup]);

  // Background music playback for non-audio Vibes (standalone audio Vibes play inside VibeRenderer)
  useEffect(() => {
    const audioSource = currentItem?.type === 'audio' ? null : (currentItem?.music?.audioUrl || null);
    if (!audioSource || activeStoryIndex === null) {
      if (storyAudioRef.current) {
        storyAudioRef.current.pause();
        storyAudioRef.current = null;
      }
      return;
    }
    if (!storyAudioRef.current || storyAudioRef.current.src !== audioSource) {
      storyAudioRef.current?.pause();
      storyAudioRef.current = new Audio(audioSource);
      storyAudioRef.current.loop = true;
    }
    storyAudioRef.current.muted = isMuted;
    if (effectivePaused) storyAudioRef.current.pause();
    else storyAudioRef.current.play().catch((err) => __log.warn('[Vibes] audio play deferred:', err?.message));
  }, [currentItem, activeStoryIndex, effectivePaused, isMuted]);

  useEffect(() => () => {
    clearTimeout(holdTimerRef.current);
    storyAudioRef.current?.pause();
    storyAudioRef.current = null;
  }, []);

  const stopStagePointer = (e) => {
    clearTimeout(holdTimerRef.current);
    e.stopPropagation();
  };

  const stopStageProps = {
    onClick: (e) => e.stopPropagation(),
    onMouseDown: stopStagePointer,
    onMouseUp: stopStagePointer,
    onTouchStart: stopStagePointer,
    onTouchEnd: stopStagePointer,
  };

  // Tap & Gesture handling on immersive stage
  const handleStagePointerDown = (e) => {
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    gestureStartRef.current = { x: clientX, y: clientY, t: Date.now() };
    clearTimeout(holdTimerRef.current);
    holdTimerRef.current = setTimeout(() => {
      setIsPaused(true);
      setIsHoldingChromeHidden(true);
    }, 200);
  };

  const handleStagePointerEnd = (e) => {
    clearTimeout(holdTimerRef.current);
    const wasHolding = isHoldingChromeHidden;
    setIsHoldingChromeHidden(false);
    if (wasHolding) {
      setIsPaused(false);
      gestureStartRef.current = null;
      return;
    }
    const start = gestureStartRef.current;
    gestureStartRef.current = null;
    if (!start) return;

    const endX = e.changedTouches ? e.changedTouches[0].clientX : e.clientX;
    const endY = e.changedTouches ? e.changedTouches[0].clientY : e.clientY;
    const dx = endX - start.x;
    const dy = endY - start.y;

    if (dy > 90 && Math.abs(dy) > Math.abs(dx)) {
      handleCloseStory();
      return;
    }
    if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) handleNextGroup();
      else handlePrevGroup();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const isRight = (endX - rect.left) > rect.width / 2;
    const svc = getStoryService();
    const canTrackAnalytics = Boolean(currentItem?.id && !isReadOnlySnapshot && !currentItem?.isSponsored && !String(currentItem.id).startsWith('camp_'));
    if (isRight) {
      if (canTrackAnalytics) {
        svc.trackStoryAnalytics(currentItem.id, 'forward').catch((err) => {
          __log.warn('Vibe forward analytics not buffered', err?.message);
        });
      }
      advanceItemOrGroup();
    } else {
      if (canTrackAnalytics) {
        svc.trackStoryAnalytics(currentItem.id, 'back').catch((err) => {
          __log.warn('Vibe back analytics not buffered', err?.message);
        });
      }
      retreatItemOrGroup();
    }
  };

  useEffect(() => {
    if (activeStoryIndex === null) return undefined;
    const onKey = (e) => {
      // Overlays (report/share/gift/viewers/highlight/delete) own the keyboard
      // while they are open; arrows must not change the Vibe behind them.
      if (effectivePaused) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') handleCloseStory();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        advanceItemOrGroup();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        retreatItemOrGroup();
      } else if (e.key === 'Escape') {
        handleCloseStory();
      } else if (e.key === ' ') {
        e.preventDefault();
        setIsPaused((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeStoryIndex, advanceItemOrGroup, retreatItemOrGroup, handleCloseStory, effectivePaused]);

  const [reactingId, setReactingId] = useState(null);
  const handleSendReaction = async (emoji) => {
    if (!currentItem?.id || reactingId) return;
    if (!canReactToCurrent) {
      toast.info('Reactions are disabled on this Vibe.');
      return;
    }
    setReactingId(currentItem.id);
    const id = Date.now() + Math.random();
    const normKey = normalizeVibeReactionKey(emoji) || 'love';
    setFlyingParticles((prev) => [...prev, { id, reactionKey: normKey, x: Math.random() * 60 + 20 }]);
    setTimeout(() => {
      setFlyingParticles((prev) => prev.filter((p) => p.id !== id));
    }, 1500);
    setStories((prev) => prev.map((g) => {
      if (g.id !== currentStory?.id) return g;
      return {
        ...g,
        items: (g.items || []).map((it) => (it.id === currentItem.id ? { ...it, userReaction: normKey } : it)),
      };
    }));
    try {
      await getStoryService().reactToStory(currentItem.id, emoji);
    } catch (err) {
      toast.error(err?.message || 'Reaction could not be sent');
    } finally {
      setReactingId(null);
    }
  };

  const [gifting, setGifting] = useState(false);
  const handleOpenGiftPicker = async () => {
    if (!user?.uid || !currentItem?.id) return;
    if (!canGiftCurrent) {
      toast.info('Gifts are turned off for this Vibe.');
      return;
    }
    setIsPaused(true);
    setGiftSheetOpen(true);
    setLoadingGiftBalance(true);
    try {
      const bal = await getMonetizationService().getBalance(user.uid, { forceRefresh: true });
      setGiftBalance(typeof bal === 'number' ? bal : null);
    } catch {
      setGiftBalance(null);
    } finally {
      setLoadingGiftBalance(false);
    }
  };

  const handleGiftCoin = async (giftOverride = null) => {
    if (!user?.uid || gifting || !currentItem?.id) return;
    const storyUserId = currentStory?.user?.id || currentStory?.userId;
    if (!storyUserId) { toast.error('Recipient unknown'); return; }
    if (storyUserId === user.uid) { toast.error('You cannot gift yourself'); return; }
    const gift = giftOverride || VIRTUAL_GIFTS.find((g) => g.type === selectedGiftType) || VIRTUAL_GIFTS[0];
    if (!gift) return;
    setGifting(true);
    try {
      const res = await getMonetizationService().sendVibeGift(currentItem.id, gift.type);
      if (res?.success) {
        if (typeof res.newBalance === 'number') setGiftBalance(res.newBalance);
        const burstId = Date.now() + Math.random();
        setFlyingParticles((prev) => [...prev, { id: burstId, giftType: gift.type, x: 50 }]);
        setTimeout(() => {
          setFlyingParticles((prev) => prev.filter((p) => p.id !== burstId));
        }, 1500);
        toast.success(`Sent ${gift.name} (${gift.coins} Coins) to ${currentStory?.user?.name}!`);
        setGiftSheetOpen(false);
        setIsPaused(false);
      } else {
        toast.error(res?.message || 'Gift could not be sent');
      }
    } catch (err) {
      toast.error(err?.message || 'Gift could not be sent');
    } finally {
      setGifting(false);
    }
  };

  const [replying, setReplying] = useState(false);
  const bumpStoryReplyStat = useCallback((storyId) => {
    setStories((prev) => prev.map((g) => {
      if (g.id !== currentStory?.id) return g;
      return {
        ...g,
        items: (g.items || []).map((it) => {
          if (it.id !== storyId) return it;
          const prevStats = it.stats || {};
          return { ...it, stats: { ...prevStats, replies: (Number(prevStats.replies) || 0) + 1 } };
        }),
      };
    }));
  }, [currentStory?.id]);

  const formatVibeReplyError = (err, fallback) => {
    const raw = String(err?.message || '').trim();
    const lower = raw.toLowerCase();
    if (!raw || lower === 'internal' || lower === 'functions/internal' || lower.includes('internal server error')) {
      return fallback;
    }
    return raw;
  };

  const handleSendReply = async (e) => {
    e.preventDefault();
    const text = replyText.trim();
    if (!text || replying) return;
    if (!canReplyToCurrent) {
      toast.info('Replies are restricted on this Vibe.');
      return;
    }
    if (!currentItem?.id) { toast.error('Vibe not found'); return; }
    setReplying(true);
    try {
      const res = await getStoryService().replyToStory(currentItem.id, text);
      if (res?.requested) {
        toast.info(`Message request sent to ${currentStory?.user?.name || 'creator'}`);
      } else {
        bumpStoryReplyStat(currentItem.id);
        toast.success(`Reply sent to ${currentStory?.user?.name || 'creator'}`, res?.conversationId ? {
          action: {
            label: 'Open chat',
            onClick: () => {
              handleCloseStory();
              navigate(`/chat/${res.conversationId}`);
            },
          },
        } : undefined);
      }
      setReplyText('');
    } catch (err) {
      toast.error(formatVibeReplyError(err, 'Reply could not be sent. Please try again.'));
    } finally {
      setReplying(false);
    }
  };

  const handleSubmitQuestionAnswer = async (e) => {
    e.preventDefault();
    const answer = questionAnswer.trim();
    if (!answer || submittingQuestion || !currentItem?.id) return;
    if (!canReplyToCurrent) {
      toast.info('Replies are restricted on this Vibe.');
      return;
    }
    setSubmittingQuestion(true);
    try {
      const promptTitle = questionSticker?.data?.prompt || 'Q&A';
      const res = await getStoryService().replyToStory(currentItem.id, `[Q&A: ${promptTitle}] ${answer}`);
      if (res?.requested) {
        toast.info(`Message request sent to ${currentStory?.user?.name || 'creator'}`);
      } else {
        bumpStoryReplyStat(currentItem.id);
        toast.success('Answer sent!', res?.conversationId ? {
          action: {
            label: 'Open chat',
            onClick: () => {
              handleCloseStory();
              navigate(`/chat/${res.conversationId}`);
            },
          },
        } : undefined);
      }
      setQuestionAnswer('');
    } catch (err) {
      toast.error(formatVibeReplyError(err, 'Could not send Q&A answer. Please try again.'));
    } finally {
      setSubmittingQuestion(false);
    }
  };

  const currentAudienceLabel = currentItem?.visibility && currentItem.visibility !== 'public'
    ? getAudienceMeta(currentItem.visibility).shortLabel
    : null;

  return (
    <div
      className={cn(
        'min-h-[100dvh] w-full select-none transition-colors duration-300 pb-24',
        'arv-page'
      )}
    >
      {/* ==================== TOP APP HEADER (standalone fallback only) ==================== */}
      {!hasTopAppBar && (
      <header
        className={cn(
          'sticky top-0 z-30 px-4 pt-4 pb-3 flex items-center justify-between border-b transition-all',
          blurEnabled && 'backdrop-blur',
          isDark
            ? (blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/10 shadow-2xl' : 'bg-arv-canvas border-white/10 shadow-2xl')
            : (blurEnabled ? 'bg-white/90 border-arv-line shadow-sm' : 'bg-white border-arv-line shadow-sm')
        )}
      >
        <div className="flex items-center gap-3">
          <ArvdoulLogo size={32} showWordmark={false} />
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <h1 className={cn('text-2xl font-black tracking-tight font-display', isDark ? 'text-onmedia' : 'text-arv-ink')}>
                Vibes
              </h1>
              {isOffline && (
                <span className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold',
                  isDark ? 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]' : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]'
                )}>
                  <WifiOff className="w-3 h-3" aria-hidden="true" />
                  <span>Offline</span>
                </span>
              )}
            </div>
            <div className="w-10 h-1 rounded-full mt-0.5" style={{ background: BRAND_GRADIENT }} />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setStoriesNonce((n) => n + 1)}
            aria-label="Refresh Vibes feed"
            className={cn(
              'w-11 h-11 rounded-2xl flex items-center justify-center transition-colors cursor-pointer',
              isDark
                ? 'bg-white/5 border border-white/10 text-arv-ink-muted hover:text-onmedia hover:bg-white/10'
                : 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:text-onaccent hover:bg-[var(--arv-surface-pressed)]'
            )}
          >
            <RefreshCw className={cn('w-4 h-4', storiesLoading && 'animate-spin')} />
          </button>

          <button
            type="button"
            onClick={() => setIsSearchOpen((prev) => !prev)}
            aria-label="Search Vibes"
            className={cn(
              'w-11 h-11 rounded-2xl flex items-center justify-center transition-colors cursor-pointer',
              isDark
                ? 'bg-white/5 border border-white/10 text-arv-ink-muted hover:text-onmedia hover:bg-white/10'
                : 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:text-onaccent hover:bg-[var(--arv-surface-pressed)]'
            )}
          >
            <Search className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => navigate('/create-story')}
            aria-label="Create new Vibe"
            className={cn(
              'w-11 h-11 rounded-2xl flex items-center justify-center transition-colors cursor-pointer',
              isDark
                ? 'bg-white/5 border border-white/10 text-arv-ink-muted hover:text-onmedia hover:bg-white/10'
                : 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:text-onaccent hover:bg-[var(--arv-surface-pressed)]'
            )}
          >
            <Camera className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={handleOpenArchive}
            aria-label="Vibe memories archive"
            className={cn(
              'w-11 h-11 rounded-2xl flex items-center justify-center transition-colors cursor-pointer',
              isDark
                ? 'bg-white/5 border border-white/10 text-arv-ink-muted hover:text-onmedia hover:bg-white/10'
                : 'bg-arv-surface-inset border border-arv-line text-arv-ink hover:text-onaccent hover:bg-[var(--arv-surface-pressed)]'
            )}
          >
            <Calendar className="w-5 h-5" />
          </button>
        </div>
      </header>
      )}

      {/* ==================== EXPANDABLE SEARCH BAR (standalone fallback only) ==================== */}
      {!hasTopAppBar && (
      <AnimatePresence>
        {isSearchOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="px-4 py-2 max-w-6xl mx-auto"
          >
            <div
              className={cn(
                'flex items-center gap-3 px-3.5 py-2.5 rounded-2xl border transition-all',
                isDark
                  ? 'bg-white/5 border-white/10 focus-within:border-white/40'
                  : 'bg-white border-arv-line focus-within:border-arv-line-strong shadow-sm'
              )}
            >
              <Search className="w-4 h-4 text-arv-ink-muted" aria-hidden="true" />
              <input
                aria-label="Search friends, vibes, or moments"
                type="text"
                placeholder="Search creators, vibes, or moments..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-transparent text-sm focus:outline-none placeholder:text-arv-ink-secondary"
                autoFocus
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className={cn(
                    'min-w-[44px] min-h-[44px] -mr-2 rounded-xl flex items-center justify-center cursor-pointer transition-colors',
                    isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      )}

      {/* ==================== CATEGORY FILTER TABS ==================== */}
      <div className="px-4 pt-1 pb-3.5 overflow-x-auto no-scrollbar flex items-center justify-between gap-3 max-w-6xl mx-auto">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {CATEGORY_TABS.map((tab) => {
            const isActive = activeCategory === tab.id;
            const Icon = tab.icon;

            return (
              <button
                type="button"
                key={tab.id}
                onClick={() => setActiveCategory(tab.id)}
                className={cn(
                  'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold tracking-wide whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer',
                  isActive
                    ? 'text-onmedia shadow-md'
                    : isDark
                      ? 'bg-white/5 hover:bg-white/10 text-arv-ink-muted border border-white/10'
                      : 'bg-white hover:bg-[var(--arv-surface-hover)] text-arv-ink border border-arv-line shadow-sm'
                )}
                style={isActive ? { background: BRAND_GRADIENT } : undefined}
              >
                {Icon && <Icon className="w-3.5 h-3.5" aria-hidden="true" />}
                {tab.label}
              </button>
            );
          })}
        </div>
        {hasTopAppBar && isOffline && (
          <span
            className={cn(
              'inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0',
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]' : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]'
            )}
          >
            <WifiOff className="w-3 h-3" aria-hidden="true" />
            <span>Offline</span>
          </span>
        )}
      </div>

      {/* ==================== VIBES GRID ==================== */}
      <div className="px-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5 md:gap-4 max-w-6xl mx-auto">
        {/* CREATE VIBE CARD */}
        <motion.button
          type="button"
          whileHover={motionEnabled ? { scale: 1.02 } : undefined}
          whileTap={motionEnabled ? { scale: 0.97 } : undefined}
          onClick={() => navigate('/create-story')}
          className={cn(
            'relative aspect-[3/4.5] rounded-3xl p-4 flex flex-col items-center justify-center cursor-pointer transition-all group overflow-hidden border-2 border-dashed text-center',
            isDark
              ? 'bg-arv-surface-inset border-white/20 hover:border-white/40'
              : 'bg-white border-arv-line hover:border-arv-line-strong shadow-sm'
          )}
        >
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg mb-3 group-hover:scale-105 transition-transform"
            style={{ background: BRAND_GRADIENT }}
          >
            <Plus className="w-7 h-7 text-onmedia" aria-hidden="true" />
          </div>
          <span className={cn('text-sm font-bold tracking-tight', isDark ? 'text-onmedia' : 'text-arv-ink')}>
            Add Vibe
          </span>
          <span className={cn('text-[11px] mt-0.5', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            Share a 24h moment
          </span>
        </motion.button>

        {/* Cold-only Vibes skeleton cards when no warm/cached items exist yet */}
        {storiesLoading && filteredStories.length === 0 && (
          <StoriesSkeleton isDark={isDark} count={5} />
        )}

        {storiesError && !storiesLoading && (
          <div className="col-span-2 sm:col-span-3">
            <ErrorState
              title="Could not load Vibes"
              message={storiesError}
              onRetry={() => setStoriesNonce((n) => n + 1)}
            />
          </div>
        )}

        {filteredStories.length === 0 && !storiesLoading && !storiesError && (
          <div className={cn(
            'col-span-1 sm:col-span-2 lg:col-span-3 aspect-[3/4.5] sm:aspect-auto rounded-3xl p-6 flex flex-col items-center justify-center text-center border',
            isDark ? 'bg-white/[0.03] border-white/10 text-arv-ink-muted' : 'bg-white border-arv-line text-arv-ink-secondary shadow-sm'
          )}>
            <div className={cn('w-12 h-12 rounded-2xl flex items-center justify-center mb-3', isDark ? 'bg-white/10' : 'bg-arv-surface-inset')}>
              <Sparkles className="w-6 h-6" aria-hidden="true" />
            </div>
            <p className={cn('text-sm font-bold', isDark ? 'text-onmedia' : 'text-arv-ink')}>
              No Vibes in feed yet
            </p>
            <p className="text-xs mt-1 max-w-[240px] leading-relaxed">
              Vibes stay active for 24 hours. Share a photo, video, or text Vibe to start the wave.
            </p>
          </div>
        )}

        {filteredStories.map((story, index) => (
          <motion.div
            key={story.id}
            role="button"
            tabIndex={0}
            aria-label={`Open Vibe by ${story.user.name}`}
            whileHover={motionEnabled ? { scale: 1.02 } : undefined}
            whileTap={motionEnabled ? { scale: 0.97 } : undefined}
            onClick={() => handleOpenStory(index)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleOpenStory(index);
              }
            }}
            className="arv-glass-c relative aspect-[3/4.5] rounded-3xl p-3 flex flex-col justify-between cursor-pointer transition-all group overflow-hidden hover:border-arvdoul-purple/40"
          >
            {/* Card Background Thumbnail by Media Type */}
            {story.mediaType === 'text' ? (
              <div
                className="absolute inset-0 w-full h-full flex items-center justify-center p-4 text-center"
                style={{ background: story.backgroundColor || BRAND_GRADIENT }}
              >
                <p className="text-sm font-bold text-onmedia line-clamp-4 leading-snug">
                  {story.caption || 'Text Vibe'}
                </p>
              </div>
            ) : story.mediaType === 'audio' ? (
              <div
                className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-2 p-4"
                style={{ background: story.backgroundColor || BRAND_GRADIENT }}
              >
                <Music className="w-8 h-8 text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]" aria-hidden="true" />
                {story.caption && (
                  <p className="text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] text-center line-clamp-2">{story.caption}</p>
                )}
              </div>
            ) : story.mediaType === 'video' ? (
              story.coverUrl ? (
                <LazyImage
                  src={story.coverUrl}
                  alt={story.caption || story.user.name}
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
              ) : (
                <video
                  src={story.mediaUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                />
              )
            ) : (
              <LazyImage
                src={story.mediaUrl}
                alt={story.caption || story.user.name}
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
            )}

            <div className="absolute inset-0 bg-gradient-to-b from-black/75 via-transparent to-black/85 pointer-events-none" />

            {/* Top Creator Meta & Unseen Ring */}
            <div className="relative z-10 flex items-start justify-between w-full gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <div
                  className={cn(
                    'relative p-0.5 rounded-full shrink-0',
                    !story.hasUnseen && 'bg-white/30'
                  )}
                  style={story.hasUnseen ? { background: BRAND_GRADIENT } : undefined}
                >
                  <LazyImage
                    src={story.user.avatar}
                    alt={story.user.name}
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-full object-cover bg-[var(--arv-bg-dark)]"
                  />
                </div>

                <div className="flex flex-col leading-tight min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="text-xs font-bold text-onmedia truncate">
                      {story.user.id === user?.uid ? 'Your Vibe' : story.user.name}
                    </span>
                    {story.user.verified && (
                      <CheckCircle2 className="w-3 h-3 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                    )}
                  </div>
                  {story.timeAgo && (
                    <span className="text-[10px] text-onmedia-muted font-medium">
                      {story.timeAgo}
                    </span>
                  )}
                </div>
              </div>

              {story.isSponsored && (
                <div className={cn(
                  'px-2 py-0.5 rounded-lg border border-[color-mix(in_srgb,var(--arv-warning)_50%,transparent)] text-[10px] font-bold tracking-wide text-[var(--arv-warning)] shrink-0',
                  blurEnabled ? 'bg-black/65 backdrop-blur' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)]'
                )}>
                  Sponsored
                </div>
              )}
            </div>

            {/* Bottom Media Badge, Sponsor CTA & Segment Count */}
            <div className="relative z-10 flex items-center justify-between w-full pt-2 gap-1.5">
              {story.isSponsored ? (
                <div
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl text-[10px] font-bold text-onmedia shadow-md truncate"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <span className="truncate">{story.ctaText || 'Learn More'}</span>
                  <ExternalLink className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                </div>
              ) : (
                <div className={cn(
                  'w-7 h-7 rounded-xl border border-white/15 flex items-center justify-center text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]',
                  blurEnabled ? 'bg-black/50 backdrop-blur' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_85%,transparent)]'
                )}>
                  {story.badgeType === 'video' && <Video className="w-3.5 h-3.5" aria-hidden="true" />}
                  {story.badgeType === 'image' && <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />}
                  {story.badgeType === 'audio' && <Music className="w-3.5 h-3.5" aria-hidden="true" />}
                  {story.badgeType === 'text' && <Type className="w-3.5 h-3.5" aria-hidden="true" />}
                  {story.badgeType === 'event' && <Calendar className="w-3.5 h-3.5 text-[var(--arv-info)]" aria-hidden="true" />}
                </div>
              )}

              {story.itemsCount > 1 && (
                <div className={cn(
                  'flex items-center gap-1 px-2 py-1 rounded-full border border-white/15',
                  blurEnabled ? 'bg-black/50 backdrop-blur' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_85%,transparent)]'
                )}>
                  {Array.from({ length: Math.min(story.itemsCount, 6) }).map((_, i) => (
                    <div
                      key={i}
                      className={cn(
                        'w-1.5 h-1.5 rounded-full',
                        i === 0 ? 'bg-white' : 'bg-white/40'
                      )}
                    />
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        ))}
      </div>

      {/* Pagination Load More */}
      {!storiesLoading && feedHasMore && (
        <div className="mt-6 flex justify-center px-4">
          <button
            type="button"
            onClick={handleLoadMoreFeed}
            disabled={loadingMore}
            className={cn(
              'min-h-[44px] px-6 py-2.5 rounded-2xl text-xs font-bold border transition-colors cursor-pointer disabled:opacity-60',
              isDark
                ? 'bg-white/5 border-white/15 text-onmedia hover:bg-white/10'
                : 'bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)] shadow-sm'
            )}
          >
            {loadingMore ? 'Loading more Vibes…' : 'Load more Vibes'}
          </button>
        </div>
      )}

      {/* ==================== FULLSCREEN IMMERSIVE VIBE VIEWER ==================== */}
      <AnimatePresence>
        {activeStoryIndex !== null && currentStory && (
          <motion.div
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.16 }}
            className="fixed inset-0 z-50 bg-black flex items-center justify-center overflow-hidden"
            ref={viewerDialog.dialogRef}
            onKeyDown={viewerDialog.handleKeyDown}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={`Viewing Vibes by ${currentStory.user.name}`}
          >
            {/* Desktop Previous Creator Button */}
            {activeStoryIndex > 0 && !isHoldingChromeHidden && (
              <button
                type="button"
                onClick={handlePrevGroup}
                aria-label="Previous creator Vibes"
                className="hidden md:flex absolute left-6 z-40 w-12 h-12 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur border border-white/15 items-center justify-center text-onmedia cursor-pointer"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
            )}

            {/* Desktop Next Creator Button */}
            {activeStoryIndex + 1 < filteredStories.length && !isHoldingChromeHidden && (
              <button
                type="button"
                onClick={handleNextGroup}
                aria-label="Next creator Vibes"
                className="hidden md:flex absolute right-6 z-40 w-12 h-12 rounded-full bg-white/10 hover:bg-white/20 backdrop-blur border border-white/15 items-center justify-center text-onmedia cursor-pointer"
              >
                <ChevronRight className="w-6 h-6" />
              </button>
            )}

            {/* Centered 9:16 Stage Frame */}
            <div className="relative w-full h-full md:max-w-[460px] md:h-[92vh] md:rounded-3xl overflow-hidden bg-[var(--arv-bg-dark-elevated)] flex flex-col justify-between md:border md:border-white/15 shadow-2xl">

              {/* Segmented Progress Bars */}
              <div className={cn(
                'absolute top-0 left-0 right-0 z-30 p-3 pt-4 flex gap-1.5 transition-opacity duration-150',
                isHoldingChromeHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
              )}>
                {currentStory.items?.map((item, idx) => {
                  const isPast = idx < activeItemIndex;
                  const isCurrent = idx === activeItemIndex;
                  return (
                    <div
                      key={item.id || idx}
                      className="h-1 flex-1 bg-white/25 rounded-full overflow-hidden"
                    >
                      <div
                        ref={isCurrent ? currentProgressFillRef : null}
                        className="h-full bg-white"
                        style={{
                          width: isPast ? '100%' : isCurrent ? `${storyProgressRef.current}%` : '0%',
                        }}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Top Navigation Bar */}
              <div className={cn(
                'absolute top-7 left-0 right-0 z-30 px-3 flex items-center justify-between gap-2 transition-opacity duration-150',
                isHoldingChromeHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
              )}>
                <button
                  type="button"
                  onClick={() => {
                    const realProfileId = currentStory.isSponsored
                      ? (currentStory.advertiserId && !String(currentStory.advertiserId).startsWith('sponsor_') ? currentStory.advertiserId : null)
                      : currentStory.user.id;
                    if (realProfileId) {
                      handleCloseStory();
                      navigate(`/profile/${realProfileId}`);
                    }
                  }}
                  className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                >
                  <LazyImage
                    src={currentStory.user.avatar}
                    alt={currentStory.user.name}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-full border-2 border-white/70 object-cover shrink-0"
                  />
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-bold text-onmedia truncate drop-shadow">
                        {currentStory.user.name}
                      </span>
                      {currentStory.user.verified && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                      )}
                      {currentStory.timeAgo && (
                        <span className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] shrink-0">• {currentStory.timeAgo}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      {currentStory.user.username && (
                        <span className="text-[11px] font-mono text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] truncate">
                          @{currentStory.user.username}
                        </span>
                      )}
                      {currentAudienceLabel && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/15 text-[10px] font-semibold text-onmedia shrink-0">
                          <Shield className="w-2.5 h-2.5" aria-hidden="true" />
                          <span>{currentAudienceLabel}</span>
                        </span>
                      )}
                      {activeLocationText && (
                        <span className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] flex items-center gap-1 truncate">
                          <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                          {activeLocationText}
                        </span>
                      )}
                    </div>
                  </div>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  {isOwnStory && !archivedPreviewGroup && (
                    <button
                      type="button"
                      onClick={handleOpenViewers}
                      aria-label="See who viewed this Vibe"
                      className="h-11 px-3 rounded-full bg-black/50 backdrop-blur flex items-center justify-center gap-1.5 text-onmedia cursor-pointer"
                    >
                      <Users className="w-4 h-4" />
                      <span className="text-xs font-bold">{currentItem?.views ?? currentStory.viewsCount ?? '—'}</span>
                    </button>
                  )}
                  {isOwnStory && (
                    <button
                      type="button"
                      onClick={handleOpenHighlightSheet}
                      aria-label="Save Vibe to Highlight"
                      className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer"
                    >
                      <Bookmark className="w-4 h-4" />
                    </button>
                  )}
                  {isOwnStory && !isReadOnlySnapshot && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteStory(true)}
                      aria-label="Delete this Vibe"
                      className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia hover:text-[var(--arv-error)] cursor-pointer"
                    >
                      {deletingStory ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                    </button>
                  )}
                  {!isOwnStory && !isReadOnlySnapshot && !String(currentItem?.id || '').startsWith('camp_') && (
                    <button
                      type="button"
                      onClick={handleOpenReport}
                      aria-label="Report this Vibe"
                      className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia hover:text-[var(--arv-warning)] cursor-pointer"
                    >
                      <Flag className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsPaused((p) => !p)}
                    aria-label={isPaused ? 'Resume Vibe' : 'Pause Vibe'}
                    className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer"
                  >
                    {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                  </button>
                  {canShareCurrent && (
                    <button
                      type="button"
                      onClick={handleOpenShareSheet}
                      aria-label="Share this Vibe"
                      className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer"
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    aria-label={isMuted ? 'Unmute Vibe' : 'Mute Vibe'}
                    className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer"
                  >
                    {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleCloseStory}
                    aria-label="Close Vibes viewer"
                    className="w-11 h-11 rounded-full bg-black/50 backdrop-blur flex items-center justify-center text-onmedia cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Interactive Multi-Media Stage powered by shared VibeRenderer */}
              <div
                onMouseDown={handleStagePointerDown}
                onMouseUp={handleStagePointerEnd}
                onTouchStart={handleStagePointerDown}
                onTouchEnd={handleStagePointerEnd}
                className="relative w-full h-full cursor-pointer"
              >
                {!currentItem ? (
                  <div className="w-full h-full flex flex-col items-center justify-center px-6 text-center bg-[var(--arv-bg-dark-elevated)] text-onmedia" role="status">
                    <p className="font-semibold">Vibe unavailable</p>
                  </div>
                ) : (
                  <VibeRenderer
                    vibe={currentItem}
                    interactiveMode="viewer"
                    isPaused={effectivePaused}
                    isMuted={isMuted}
                    videoRef={stageVideoRef}
                    hideChrome={isHoldingChromeHidden}
                    onVideoBuffering={setIsVideoBuffering}
                    onVideoProgress={({ progressPercent }) => {
                      const now = performance.now();
                      if (progressPercent >= 100 || now - lastProgressCommitRef.current >= 100) {
                        lastProgressCommitRef.current = now;
                        updateStoryProgress(progressPercent);
                      }
                    }}
                    onVideoEnded={() => {
                      if (currentItem?.id && !isReadOnlySnapshot && !currentItem?.isSponsored && !String(currentItem.id).startsWith('camp_')) {
                        getStoryService().reportStoryCompletion(currentItem.id).catch((e) => {
                          __log.warn('[Vibes] completion not reported:', e?.message);
                        });
                      }
                      advanceItemOrGroup();
                    }}
                    onCloseUnavailable={handleCloseStory}
                  >
                  {/* GIF Sticker Overlay */}
                  {gifSticker?.data?.url && (
                    <div className="absolute top-24 right-4 z-20 w-24 rounded-2xl overflow-hidden border border-white/30 shadow-xl pointer-events-none">
                      <LazyImage src={gifSticker.data.url} alt={gifSticker.data.title || 'GIF sticker'} className="w-full h-auto" />
                    </div>
                  )}

                  {/* Countdown Sticker */}
                  {countdownSticker && (
                    <CountdownSticker sticker={countdownSticker} stopStageProps={stopStageProps} />
                  )}

                  {/* Interactive Poll Sticker */}
                  {pollSticker && (
                    <div
                      {...stopStageProps}
                      className="absolute bottom-40 left-4 right-4 z-20"
                    >
                      <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl">
                        {poll.loading ? (
                          <div className="space-y-2">
                            <div className="h-4 w-3/4 rounded bg-white/10" />
                            <div className="h-9 rounded-xl bg-white/10" />
                          </div>
                        ) : poll.error ? (
                          <p className="text-xs text-[var(--arv-error)]">{poll.error}</p>
                        ) : poll.data ? (
                          <>
                            <p className="text-sm font-bold mb-2.5 text-center">{poll.data.question}</p>
                            <div className="space-y-2">
                              {poll.data.options.map((opt, i) => {
                                const total = (poll.data.votes || []).reduce((a, b) => a + (b || 0), 0);
                                const count = poll.data.votes?.[i] || 0;
                                const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                                const revealed = poll.voted !== null;
                                return (
                                  <button
                                    type="button"
                                    key={i}
                                    onClick={(e) => { e.stopPropagation(); handleVotePoll(i); }}
                                    disabled={revealed}
                                    className={cn(
                                      'relative w-full min-h-[44px] text-left rounded-xl px-3 py-2 text-xs font-semibold overflow-hidden border transition-colors cursor-pointer',
                                      revealed
                                        ? (poll.voted === i ? 'border-white bg-white/20' : 'border-white/10 bg-white/5')
                                        : 'border-white/20 bg-white/10 hover:bg-white/20'
                                    )}
                                  >
                                    {revealed && (
                                      <span
                                        className="absolute inset-y-0 left-0 opacity-30"
                                        style={{ width: `${pct}%`, background: BRAND_GRADIENT }}
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span className="relative flex items-center justify-between gap-2">
                                      <span className="inline-flex items-center gap-1.5">
                                        <span>{opt}</span>
                                        {poll.voted === i && <Check className="w-3.5 h-3.5 text-onmedia shrink-0" aria-hidden="true" />}
                                      </span>
                                      {revealed && <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] tabular-nums">{pct}%</span>}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {/* Interactive Quiz Sticker */}
                  {quizSticker && !pollSticker && (
                    <div
                      {...stopStageProps}
                      className="absolute bottom-40 left-4 right-4 z-20"
                    >
                      <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl">
                        {quiz.loading ? (
                          <div className="space-y-2">
                            <div className="h-4 w-3/4 rounded bg-white/10" />
                            <div className="h-9 rounded-xl bg-white/10" />
                          </div>
                        ) : quiz.error ? (
                          <p className="text-xs text-[var(--arv-error)]">{quiz.error}</p>
                        ) : quiz.data ? (
                          <>
                            <div className="flex items-center justify-center gap-1.5 mb-2">
                              <Award className="w-4 h-4 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
                              <p className="text-sm font-bold text-center">{quiz.data.question}</p>
                            </div>
                            <div className="space-y-1.5">
                              {quiz.data.options.map((opt, i) => {
                                const revealed = quiz.answered !== null;
                                const isSelected = quiz.answered?.option === i;
                                const isCorrect = (quiz.data.correctOption ?? 0) === i;
                                const answersMap = quiz.data.answers || {};
                                const total = Object.values(answersMap).reduce((a, b) => a + (Number(b) || 0), 0);
                                const count = Number(answersMap[i]) || 0;
                                const pct = total > 0 ? Math.round((count / total) * 100) : 0;
                                return (
                                  <button
                                    type="button"
                                    key={i}
                                    onClick={(e) => { e.stopPropagation(); handleAnswerQuiz(i); }}
                                    disabled={revealed}
                                    className={cn(
                                      'relative w-full min-h-[44px] text-left rounded-xl px-3 py-2 text-xs font-semibold overflow-hidden border transition-colors cursor-pointer',
                                      revealed
                                        ? (isCorrect
                                          ? 'border-[var(--arv-success)] bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]'
                                          : isSelected
                                            ? 'border-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]'
                                            : 'border-white/10 bg-white/5')
                                        : 'border-white/20 bg-white/10 hover:bg-white/20'
                                    )}
                                  >
                                    {revealed && (
                                      <span
                                        className={cn(
                                          'absolute inset-y-0 left-0 opacity-30',
                                          isCorrect ? 'bg-[var(--arv-success)]' : isSelected ? 'bg-[var(--arv-error)]' : 'bg-white/20'
                                        )}
                                        style={{ width: `${pct}%` }}
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span className="relative flex items-center justify-between gap-2">
                                      <span className="inline-flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-full bg-white/15 flex items-center justify-center text-[10px] font-bold">
                                          {String.fromCharCode(65 + i)}
                                        </span>
                                        <span>{opt}</span>
                                        {revealed && isCorrect && <Check className="w-3.5 h-3.5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />}
                                      </span>
                                      {revealed && <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] tabular-nums">{pct}%</span>}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                            {quiz.reward > 0 && (
                              <p className="text-[11px] font-bold text-[var(--arv-warning)] text-center mt-2">+{quiz.reward} Coins earned!</p>
                            )}
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {/* Interactive Emoji Slider Sticker */}
                  {emojiSliderSticker && !pollSticker && !quizSticker && (
                    <div
                      {...stopStageProps}
                      onPointerDown={(e) => { stopStagePointer(e); setIsPaused(true); }}
                      onPointerUp={(e) => { e.stopPropagation(); setIsPaused(false); }}
                      onPointerCancel={() => setIsPaused(false)}
                      className="absolute bottom-40 left-4 right-4 z-20"
                    >
                      <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-2.5">
                        {emojiSlider.loading ? (
                          <div className="h-10 rounded-xl bg-white/10" />
                        ) : emojiSlider.error ? (
                          <p className="text-xs text-[var(--arv-error)]">{emojiSlider.error}</p>
                        ) : emojiSlider.data ? (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-sm font-bold flex items-center gap-1.5">
                                <span>{emojiSlider.data.emoji || '🔥'}</span>
                                <span>{emojiSlider.data.prompt}</span>
                              </p>
                              {emojiSlider.voted && (
                                <span className="text-[11px] font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] tabular-nums">
                                  Avg {unknownNumber(emojiSlider.data.average) == null ? '—' : `${Math.round(Number(emojiSlider.data.average))}%`} ({unknownNumber(emojiSlider.data.count) == null ? '—' : Number(emojiSlider.data.count).toLocaleString()})
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2.5">
                              <input
                                type="range"
                                min="0"
                                max="100"
                                aria-label="Emoji slider rating"
                                disabled={emojiSlider.voted || emojiSlider.submitting}
                                value={emojiSlider.voted ? (unknownNumber(emojiSlider.data.average) == null ? 0 : Math.round(Number(emojiSlider.data.average))) : emojiSlider.draftValue}
                                onChange={(e) => setEmojiSlider((s) => ({ ...s, draftValue: Number(e.target.value) }))}
                                className="flex-1 accent-[var(--arv-info)] cursor-pointer"
                              />
                              {!emojiSlider.voted && (
                                <button
                                  type="button"
                                  disabled={emojiSlider.submitting}
                                  onClick={(e) => { e.stopPropagation(); handleSubmitEmojiSlider(); }}
                                  className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-onmedia shrink-0 cursor-pointer disabled:opacity-50"
                                  style={{ background: BRAND_GRADIENT }}
                                >
                                  {emojiSlider.submitting ? '…' : 'Vote'}
                                </button>
                              )}
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {/* Interactive Q&A Sticker */}
                  {questionSticker && !pollSticker && !quizSticker && !emojiSliderSticker && (
                    <div
                      {...stopStageProps}
                      className="absolute bottom-40 left-4 right-4 z-20"
                    >
                      {isOwnStory ? (
                        <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]">
                            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{questionSticker.data.prompt}</span>
                          </div>
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] mt-1">Answers from viewers arrive in your Insights Replies &amp; direct chats.</p>
                        </div>
                      ) : !canReplyToCurrent ? (
                        <div className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]">
                            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{questionSticker.data.prompt}</span>
                          </div>
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] mt-1">Replies are restricted on this Vibe.</p>
                        </div>
                      ) : (
                        <form
                          onSubmit={handleSubmitQuestionAnswer}
                          className="bg-black/75 backdrop-blur rounded-2xl border border-white/20 p-3.5 text-onmedia shadow-xl space-y-2.5"
                        >
                          <div className="flex items-center gap-1.5 text-xs font-bold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">
                            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{questionSticker.data.prompt}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              aria-label="Answer Q&A prompt"
                              value={questionAnswer}
                              onChange={(e) => setQuestionAnswer(e.target.value)}
                              onFocus={() => setIsPaused(true)}
                              onBlur={() => setIsPaused(false)}
                              placeholder="Type your answer..."
                              className="flex-1 bg-white/10 border border-white/20 rounded-xl px-3 py-2 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] focus:outline-none focus:border-white/50"
                            />
                            <button
                              type="submit"
                              disabled={!questionAnswer.trim() || submittingQuestion}
                              className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-onmedia disabled:opacity-50 cursor-pointer"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              {submittingQuestion ? '…' : 'Send'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* Mention, Music, & Link Pills */}
                  <div
                    {...stopStageProps}
                    className={cn(
                      'absolute bottom-28 left-4 right-4 z-20 flex flex-wrap items-center gap-2 transition-opacity',
                      isHoldingChromeHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
                    )}
                  >
                    {currentItem?.music?.title && (
                      <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-black/60 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia">
                        <Music className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="truncate max-w-[160px]">{currentItem.music.title}</span>
                      </span>
                    )}
                    {mentionSticker?.data?.handle && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = mentionSticker.data.userId || mentionSticker.data.handle;
                          handleCloseStory();
                          navigate(`/profile/${encodeURIComponent(target)}`);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-black/60 hover:bg-black/80 backdrop-blur border border-white/20 text-xs font-bold text-onmedia cursor-pointer"
                      >
                        <AtSign className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{mentionSticker.data.handle}</span>
                      </button>
                    )}
                    {activeLocationText && (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-black/60 backdrop-blur border border-white/20 text-xs font-semibold text-onmedia">
                        <MapPin className="w-3.5 h-3.5 text-[var(--arv-error)]" aria-hidden="true" />
                        <span className="truncate max-w-[180px]">{activeLocationText}</span>
                      </span>
                    )}
                    {activeLinkUrl && (
                      <a
                        href={activeLinkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white text-onaccent text-xs font-bold shadow-lg"
                      >
                        <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Open link</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </a>
                    )}
                  </div>

                  {/* Flying Reactions */}
                  {flyingParticles.map((particle) => (
                    <motion.div
                      key={particle.id}
                      initial={{ opacity: 1, y: 100, scale: 1 }}
                      animate={{ opacity: 0, y: -380, scale: 1.8 }}
                      transition={{ duration: 1.1, ease: 'easeOut' }}
                      className="absolute bottom-20 pointer-events-none z-40"
                      style={{ left: `${particle.x}%` }}
                    >
                      {particle.giftType ? (
                        <VibeGiftIcon giftType={particle.giftType} className="w-9 h-9 drop-shadow-lg" />
                      ) : (
                        <VibeReactionIcon reactionKey={particle.reactionKey} className="w-9 h-9 drop-shadow-lg" />
                      )}
                    </motion.div>
                  ))}
                  </VibeRenderer>
                )}
              </div>

              {/* Bottom Action Rail */}
              <div
                {...stopStageProps}
                className={cn(
                  'absolute bottom-0 left-0 right-0 z-30 p-3.5 bg-gradient-to-t from-black via-black/85 to-transparent flex flex-col gap-2.5 transition-opacity',
                  isHoldingChromeHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
                )}
              >
                {currentStory?.isSponsored && (() => {
                  const sponsorCtaUrl = currentItem?.ctaUrl || currentStory.ctaUrl || '';
                  const sponsorCampaignId = currentItem?.campaignId || currentStory.campaignId || null;
                  const trackSponsorClick = () => {
                    try {
                      if (sponsorCampaignId) {
                        advertisingService.recordAdDeliveryEvent({
                          campaignId: sponsorCampaignId,
                          eventType: 'click',
                          placement: 'stories',
                        }).catch((e) => __log.warn('Story click delivery not recorded', e?.message));
                        advertisingService.trackAdConversion({
                          campaignId: sponsorCampaignId,
                          eventType: 'click',
                          valueCents: 0,
                        }).catch((e) => __log.warn('Story conversion not recorded', e?.message));
                      } else if (currentStory.id) {
                        getMonetizationService().recordAdImpression(currentStory.id, 'stories_click');
                      } else if (currentItem?.id) {
                        getMonetizationService().recordAdImpression(currentItem.id, 'stories_click');
                      }
                    } catch (err) {
                      __log.warn('Story click impression not recorded', err?.message);
                    }
                  };
                  const isInternalRoute = sponsorCtaUrl.startsWith('/');
                  const isSafeExternal = /^https?:\/\//i.test(sponsorCtaUrl);
                  return (
                    <div className="flex items-center justify-between p-2.5 rounded-2xl bg-black/70 border border-white/20 backdrop-blur shadow-lg">
                      <div className="min-w-0 pr-2">
                        <span className="text-[11px] font-bold text-[var(--arv-warning)] block">Sponsored Partner</span>
                        <span className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] truncate block">
                          {currentItem?.caption || currentStory.caption || 'Explore featured partner'}
                        </span>
                      </div>
                      {isInternalRoute ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            trackSponsorClick();
                            handleCloseStory();
                            navigate(sponsorCtaUrl);
                          }}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl text-onmedia text-xs font-bold whitespace-nowrap shadow-md cursor-pointer inline-flex items-center gap-1"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          <span>{currentItem?.ctaText || currentStory.ctaText || 'Learn More'}</span>
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      ) : isSafeExternal ? (
                        <a
                          href={sponsorCtaUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            e.stopPropagation();
                            trackSponsorClick();
                          }}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl text-onmedia text-xs font-bold whitespace-nowrap shadow-md inline-flex items-center gap-1"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          <span>{currentItem?.ctaText || currentStory.ctaText || 'Learn More'}</span>
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  );
                })()}

                {/* Quick Reactions & Gift */}
                {!archivedPreviewGroup && (
                  <>
                    {(canReactToCurrent || canGiftCurrent) && (
                      <div className="flex items-center justify-between px-1 gap-2">
                        {canReactToCurrent ? (
                          <div className="flex items-center justify-between flex-1">
                            {VIBE_REACTIONS.map((rx) => {
                              const isSelected = currentItem?.userReaction && currentItem.userReaction === rx.key;
                              return (
                                <button
                                  type="button"
                                  key={rx.key}
                                  aria-label={`React with ${rx.label}`}
                                  aria-pressed={Boolean(isSelected)}
                                  onClick={() => handleSendReaction(rx.key)}
                                  className={cn(
                                    'min-w-[44px] min-h-[44px] rounded-full hover:scale-110 active:scale-95 transition-transform cursor-pointer flex items-center justify-center',
                                    isSelected && 'bg-white/25 ring-1 ring-white/50 scale-105'
                                  )}
                                >
                                  <VibeReactionIcon reactionKey={rx.key} className="w-5 h-5" />
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="flex-1" />
                        )}
                        {canGiftCurrent && (
                          <button
                            type="button"
                            onClick={handleOpenGiftPicker}
                            disabled={gifting}
                            aria-label="Send Gift on this Vibe"
                            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--arv-warning)] hover:bg-[var(--arv-warning)] text-xs font-bold text-arv-ink flex items-center gap-1.5 shadow-lg disabled:opacity-60 cursor-pointer shrink-0"
                          >
                            <Gift className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{gifting ? 'Sending…' : 'Gift'}</span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Reply Bar */}
                    {canReplyToCurrent ? (
                      <form onSubmit={handleSendReply} className="flex items-center gap-2">
                        <input
                          aria-label="Send a reply"
                          type="text"
                          placeholder={`Reply to ${currentStory?.user?.name || 'creator'}...`}
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          onFocus={() => setIsPaused(true)}
                          onBlur={() => {
                            if (!replying) setIsPaused(false);
                          }}
                          className="flex-1 bg-white/10 backdrop-blur border border-white/20 rounded-full px-4 py-2.5 text-sm text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] focus:outline-none focus:border-white/50"
                        />
                        <button
                          type="submit"
                          onMouseDown={(e) => e.preventDefault()}
                          disabled={!replyText.trim() || replying}
                          aria-label="Send reply"
                          className="w-11 h-11 rounded-full flex items-center justify-center text-onmedia disabled:opacity-40 transition-opacity shadow-lg cursor-pointer shrink-0"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          {replying ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                        </button>
                      </form>
                    ) : !isOwnStory ? (
                      <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)] text-center py-1">
                        Replies are restricted on this Vibe
                      </p>
                    ) : null}
                  </>
                )}
              </div>

              {/* Owner-only Insights & Viewers Sheet */}
              <AnimatePresence>
                {viewersOpen && (
                  <motion.div
                    initial={{ y: '100%' }}
                    animate={{ y: 0 }}
                    exit={{ y: '100%' }}
                    transition={{ type: 'spring', damping: 30, stiffness: 300 }}
                    className="absolute inset-x-0 bottom-0 z-50 max-h-[76vh] rounded-t-3xl bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_98%,transparent)] backdrop-blur border-t border-white/10 flex flex-col"
                    ref={viewersDialog.dialogRef}
                    onKeyDown={viewersDialog.handleKeyDown}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Vibe viewers"
                  >
                    <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                      <div className="flex items-center gap-2 text-onmedia">
                        <Users className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
                        <span className="font-bold text-sm">
                          {viewers.loading
                            ? 'Vibe Insights'
                            : viewers.insights?.uniqueViewers != null
                              ? `${viewers.insights.uniqueViewers} ${viewers.insights.uniqueViewers === 1 ? 'viewer' : 'viewers'}`
                              : 'Vibe Insights'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setViewersOpen(false); setIsPaused(false); }}
                        aria-label="Close viewers"
                        className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center text-onmedia cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Owner Metrics Summary Bar */}
                    {!viewers.loading && viewers.insights && (
                      <div className="grid grid-cols-5 gap-1.5 px-3 py-3 border-b border-white/10 bg-white/[0.03]">
                        <div className="text-center">
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] flex items-center justify-center gap-1"><Eye className="w-3 h-3" /> Views</p>
                          <p className="text-sm font-black text-onmedia tabular-nums">{viewers.insights.views ?? '—'}</p>
                        </div>
                        <div className="text-center">
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] flex items-center justify-center gap-1"><Heart className="w-3 h-3" /> Reacts</p>
                          <p className="text-sm font-black text-onmedia tabular-nums">{viewers.insights.totalReactions ?? '—'}</p>
                        </div>
                        <div className="text-center">
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] flex items-center justify-center gap-1"><MessageCircle className="w-3 h-3" /> Replies</p>
                          <p className="text-sm font-black text-onmedia tabular-nums">{viewers.insights.replies ?? '—'}</p>
                        </div>
                        <div className="text-center">
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] flex items-center justify-center gap-1"><Share2 className="w-3 h-3" /> Shares</p>
                          <p className="text-sm font-black text-onmedia tabular-nums">{viewers.insights.shares ?? '—'}</p>
                        </div>
                        <div className="text-center">
                          <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] flex items-center justify-center gap-1"><Coins className="w-3 h-3 text-[var(--arv-warning)]" /> Coins</p>
                          <p className="text-sm font-black text-[var(--arv-warning)] tabular-nums">{viewers.insights.giftCoins ?? '—'}</p>
                        </div>
                      </div>
                    )}

                    {/* Tabs */}
                    <div className="flex gap-1.5 px-4 pt-2.5 overflow-x-auto no-scrollbar">
                      {[
                        { id: 'viewers', label: `Viewers${viewers.insights?.uniqueViewers != null ? ` (${viewers.insights.uniqueViewers})` : ''}` },
                        { id: 'reactions', label: `Reactions${viewers.insights?.totalReactions != null ? ` (${viewers.insights.totalReactions})` : ''}` },
                        { id: 'replies', label: `Replies${viewers.insights?.replies != null ? ` (${viewers.insights.replies})` : ''}` },
                        { id: 'gifts', label: `Gifts (${viewers.gifts.length})` },
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setViewers((prev) => ({ ...prev, activeTab: tab.id }))}
                          className={cn(
                            'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer shrink-0',
                            viewers.activeTab === tab.id ? 'text-onmedia' : 'bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:text-onmedia'
                          )}
                          style={viewers.activeTab === tab.id ? { background: BRAND_GRADIENT } : undefined}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="overflow-y-auto p-2 flex-1">
                      {viewers.loading ? (
                        <div className="flex items-center justify-center py-10 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] gap-2">
                          <Loader2 className="w-5 h-5 animate-spin" /> Loading insights…
                        </div>
                      ) : viewers.error ? (
                        <div className="text-center py-10 px-6">
                          <p className="text-onmedia font-semibold">Could not load viewers</p>
                          <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm mt-1">{viewers.error}</p>
                          <button
                            type="button"
                            onClick={handleOpenViewers}
                            className="mt-4 min-h-[44px] px-5 py-2.5 rounded-full bg-white/10 hover:bg-white/20 text-onmedia text-sm font-semibold cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      ) : viewers.activeTab === 'reactions' ? (
                        viewers.reactors.length === 0 ? (
                          <div className="text-center py-10 px-6">
                            <p className="text-onmedia font-semibold">No reactions yet</p>
                            <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm mt-1">
                              {viewers.showReactionDetails ? 'Reactions on this Vibe will show up here.' : 'Detailed reaction breakdown is turned off in Vibe Settings.'}
                            </p>
                          </div>
                        ) : (
                          <ul className="space-y-1">
                            {viewers.reactors.map((r) => (
                              <li key={r.userId}>
                                <button
                                  type="button"
                                  onClick={() => { setViewersOpen(false); navigate(`/profile/${r.userId}`); }}
                                  className="w-full flex items-center justify-between gap-3 p-2.5 rounded-2xl hover:bg-white/5 text-left cursor-pointer"
                                >
                                  <div className="flex items-center gap-3 min-w-0">
                                    <LazyImage
                                      src={r.avatar}
                                      alt={r.name}
                                      className="w-10 h-10 rounded-full object-cover border border-white/10"
                                    />
                                    <div className="min-w-0">
                                      <p className="text-sm font-bold text-onmedia truncate">{r.name}</p>
                                      {r.handle && <p className="text-xs font-mono text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] truncate">@{r.handle}</p>}
                                    </div>
                                  </div>
                                  <VibeReactionIcon reactionKey={r.reaction} className="w-5 h-5 shrink-0" />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )
                      ) : viewers.activeTab === 'replies' ? (
                        (viewers.replies || []).length === 0 ? (
                          <div className="text-center py-10 px-6">
                            <p className="text-onmedia font-semibold">No replies yet</p>
                            <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm mt-1">Direct replies and Q&amp;A answers to this Vibe appear here and in your chats.</p>
                          </div>
                        ) : (
                          <ul className="space-y-1.5">
                            {(viewers.replies || []).map((rep) => (
                              <li key={rep.id}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setViewersOpen(false);
                                    if (rep.conversationId) {
                                      handleCloseStory();
                                      navigate(`/chat/${rep.conversationId}`);
                                    } else {
                                      navigate(`/profile/${rep.userId}`);
                                    }
                                  }}
                                  className="w-full flex items-start gap-3 p-2.5 rounded-2xl hover:bg-white/5 text-left cursor-pointer"
                                >
                                  <LazyImage
                                    src={rep.avatar}
                                    alt={rep.name}
                                    className="w-10 h-10 rounded-full object-cover border border-white/10 shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <p className="text-sm font-bold text-onmedia truncate">{rep.name}</p>
                                      {rep.conversationId && (
                                        <span className="text-[11px] font-semibold text-[var(--arv-brand-violet)] shrink-0">Open chat</span>
                                      )}
                                    </div>
                                    <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] mt-0.5 break-words">{rep.text}</p>
                                  </div>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )
                      ) : viewers.activeTab === 'gifts' ? (
                        viewers.gifts.length === 0 ? (
                          <div className="text-center py-10 px-6">
                            <p className="text-onmedia font-semibold">No gifts received yet</p>
                            <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm mt-1">Gifts sent by viewers on this Vibe appear here.</p>
                          </div>
                        ) : (
                          <ul className="space-y-1">
                            {viewers.gifts.map((g) => (
                              <li key={g.id} className="flex items-center justify-between gap-3 p-2.5 rounded-2xl bg-white/[0.03]">
                                <div className="flex items-center gap-3 min-w-0">
                                  <LazyImage src={g.avatar} alt={g.name} className="w-10 h-10 rounded-full object-cover border border-white/10" />
                                  <div className="min-w-0">
                                    <p className="text-sm font-bold text-onmedia truncate">{g.name}</p>
                                    <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] capitalize">{g.giftType}</p>
                                  </div>
                                </div>
                                <span className="text-xs font-bold text-[var(--arv-warning)] tabular-nums shrink-0">+{g.coins} Coins</span>
                              </li>
                            ))}
                          </ul>
                        )
                      ) : viewers.items.length === 0 ? (
                        <div className="text-center py-10 px-6">
                          <p className="text-onmedia font-semibold">No views yet</p>
                          <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm mt-1">Viewers will appear here once people watch this Vibe.</p>
                        </div>
                      ) : (
                        <ul className="space-y-1">
                          {viewers.items.map((v) => (
                            <li key={v.userId}>
                              <button
                                type="button"
                                onClick={() => { setViewersOpen(false); navigate(`/profile/${v.userId}`); }}
                                className="w-full flex items-center gap-3 p-2.5 rounded-2xl hover:bg-white/5 text-left cursor-pointer"
                              >
                                <LazyImage
                                  src={v.avatar}
                                  alt={v.name}
                                  className="w-11 h-11 rounded-full object-cover border border-white/10"
                                  onError={(e) => { e.target.src = getSafeAvatarUrl(null, v.name, v.userId); }}
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="text-sm font-bold text-onmedia truncate">{v.name}</p>
                                  {v.handle && <p className="text-xs font-mono text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] truncate">@{v.handle}</p>}
                                </div>
                                {v.completed && (
                                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)]">Watched</span>
                                )}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Vibe Gift Picker Sheet (Single-Source VIRTUAL_GIFTS -> sendVibeGift) */}
              <AnimatePresence>
                {giftSheetOpen && (
                  <motion.div
                    initial={{ y: '100%' }}
                    animate={{ y: 0 }}
                    exit={{ y: '100%' }}
                    transition={{ type: 'spring', damping: 30, stiffness: 300 }}
                    className="absolute inset-x-0 bottom-0 z-50 max-h-[70vh] rounded-t-3xl bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_98%,transparent)] backdrop-blur border-t border-white/10 flex flex-col"
                    ref={giftDialog.dialogRef}
                    onKeyDown={giftDialog.handleKeyDown}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Send Vibe Gift"
                  >
                    <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                      <div className="flex items-center gap-2 text-onmedia">
                        <Gift className="w-4 h-4 text-[var(--arv-warning)]" />
                        <span className="font-bold text-sm">Send a Gift to {currentStory?.user?.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setGiftSheetOpen(false); setIsPaused(false); }}
                        aria-label="Close gift picker"
                        className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center text-onmedia cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="p-4 space-y-4 overflow-y-auto">
                      <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs">
                        <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">Your Balance</span>
                        <span className="font-bold text-[var(--arv-warning)] flex items-center gap-1 tabular-nums">
                          <Coins className="w-3.5 h-3.5" />
                          {loadingGiftBalance ? '…' : (typeof giftBalance === 'number' ? `${giftBalance.toLocaleString()} Coins` : '—')}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2.5">
                        {VIRTUAL_GIFTS.map((gift) => {
                          const active = selectedGiftType === gift.type;
                          const canAfford = typeof giftBalance === 'number' ? giftBalance >= gift.coins : true;
                          return (
                            <button
                              key={gift.type}
                              type="button"
                              onClick={() => setSelectedGiftType(gift.type)}
                              className={cn(
                                'p-3 rounded-2xl border text-center transition-all cursor-pointer flex flex-col items-center gap-1',
                                active ? 'border-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)]' : 'border-white/10 bg-white/5 hover:bg-white/10',
                                !canAfford && 'opacity-50'
                              )}
                            >
                              <VibeGiftIcon giftType={gift.type} className="w-6 h-6" />
                              <span className="text-xs font-bold text-onmedia">{gift.name}</span>
                              <span className="text-[11px] font-semibold text-[var(--arv-warning)] tabular-nums">{gift.coins} Coins</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex gap-2">
                        {typeof giftBalance === 'number' && giftBalance < ((VIRTUAL_GIFTS.find((g) => g.type === selectedGiftType)?.coins) || 0) ? (
                          <button
                            type="button"
                            onClick={() => { setGiftSheetOpen(false); handleCloseStory(); navigate('/coins'); }}
                            className="flex-1 min-h-[44px] py-2.5 rounded-xl text-onmedia text-xs font-bold cursor-pointer"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            Top Up Coins
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={gifting}
                            onClick={() => handleGiftCoin()}
                            className="flex-1 min-h-[44px] py-2.5 rounded-xl text-onmedia text-xs font-bold disabled:opacity-50 cursor-pointer"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            {gifting ? 'Sending Gift…' : `Send ${VIRTUAL_GIFTS.find((g) => g.type === selectedGiftType)?.name || 'Gift'}`}
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Report Vibe Sheet */}
              <AnimatePresence>
                {reportOpen && (
                  <motion.div
                    initial={{ y: '100%' }}
                    animate={{ y: 0 }}
                    exit={{ y: '100%' }}
                    transition={{ type: 'spring', damping: 30, stiffness: 300 }}
                    className="absolute inset-x-0 bottom-0 z-50 max-h-[72vh] rounded-t-3xl border-t border-white/10 flex flex-col bg-[var(--arv-bg-dark-elevated)]"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="vibe-report-title"
                    ref={reportDialog.dialogRef}
                    tabIndex={-1}
                    onKeyDown={reportDialog.handleKeyDown}
                  >
                    <div className="flex items-center justify-between px-5 pt-4 pb-2 border-b border-white/10">
                      <h2 id="vibe-report-title" className="text-base font-bold text-onmedia">Report this Vibe</h2>
                      <button
                        type="button"
                        onClick={() => { setReportOpen(false); setIsPaused(false); }}
                        aria-label="Close report dialog"
                        className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-onmedia cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
                      {REPORT_REASONS.map((reason) => (
                        <button
                          key={reason.value}
                          type="button"
                          onClick={() => setReportReason(reason.value)}
                          aria-pressed={reportReason === reason.value}
                          className={cn(
                            'w-full min-h-11 rounded-xl px-4 py-3 text-left text-sm font-semibold transition-colors',
                            reportReason === reason.value
                              ? 'bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] text-[var(--arv-warning)] ring-1 ring-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)]'
                              : 'bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:bg-white/10'
                          )}
                        >
                          {reason.label}
                        </button>
                      ))}
                    </div>
                    <div className="px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-white/10">
                      <button
                        type="button"
                        onClick={handleSubmitVibeReport}
                        disabled={!reportReason || reportingVibe}
                        className="w-full min-h-11 rounded-xl bg-[var(--arv-warning)] text-onaccent text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        {reportingVibe ? 'Submitting…' : 'Submit report'}
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Share Vibe Sheet */}
              <AnimatePresence>
                {shareSheetOpen && (
                  <motion.div
                    initial={{ y: '100%' }}
                    animate={{ y: 0 }}
                    exit={{ y: '100%' }}
                    transition={{ type: 'spring', damping: 30, stiffness: 300 }}
                    className={cn(
                      'absolute inset-x-0 bottom-0 z-50 max-h-[72vh] rounded-t-3xl border-t border-white/10 flex flex-col',
                      blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_98%,transparent)] backdrop-blur' : 'bg-[var(--arv-bg-dark-elevated)]'
                    )}
                    ref={shareDialog.dialogRef}
                    onKeyDown={shareDialog.handleKeyDown}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Share Vibe"
                  >
                    <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                      <div className="flex items-center gap-2 text-onmedia">
                        <Share2 className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
                        <span className="font-bold text-sm">Share Vibe</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setShareSheetOpen(false); setIsPaused(false); }}
                        aria-label="Close share sheet"
                        className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center text-onmedia cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="p-4 space-y-3 overflow-y-auto flex-1">
                      {currentItem?.visibility === 'selected' ? (
                        <div className="px-3 py-2.5 rounded-xl bg-white/5 border border-white/10 text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">
                          Deep links are disabled for Selected Users Vibes. Share directly via chat below.
                        </div>
                      ) : (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleShareViaLink(false)}
                            className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" /> Copy Deep Link
                          </button>
                          {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                            <button
                              type="button"
                              onClick={() => handleShareViaLink(true)}
                              className="flex-1 min-h-[44px] px-3 py-2 rounded-xl text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              <Share2 className="w-3.5 h-3.5" /> Share Externally
                            </button>
                          )}
                        </div>
                      )}

                      <div className="pt-2 border-t border-white/10 space-y-2">
                        <input
                          type="text"
                          value={shareSearch}
                          onChange={(e) => setShareSearch(e.target.value)}
                          placeholder="Search direct chats..."
                          aria-label="Search chats to share Vibe"
                          className="w-full min-h-[44px] bg-white/10 border border-white/15 rounded-xl px-3.5 py-2 text-xs text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] focus:outline-none focus:border-white/50"
                        />
                        {loadingShareContacts ? (
                          <div className="flex items-center justify-center py-6 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] gap-2 text-xs">
                            <Loader2 className="w-4 h-4 animate-spin" /> Loading chats…
                          </div>
                        ) : shareContactsError ? (
                          <div role="alert" className="py-4 px-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-center space-y-2">
                            <p className="text-xs text-[var(--arv-error)]">{shareContactsError}</p>
                            <button
                              type="button"
                              onClick={handleOpenShareSheet}
                              className="min-h-[44px] px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-onmedia cursor-pointer"
                            >
                              Retry
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1 max-h-44 overflow-y-auto">
                            {shareContacts
                              .filter((c) => !shareSearch.trim() || c.title.toLowerCase().includes(shareSearch.trim().toLowerCase()))
                              .map((c) => {
                                const selected = selectedShareTargets.includes(c.id);
                                return (
                                  <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => setSelectedShareTargets((prev) => (
                                      prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id]
                                    ))}
                                    className={cn(
                                      'w-full min-h-[44px] flex items-center justify-between p-2.5 rounded-xl transition-colors cursor-pointer',
                                      selected ? 'bg-white/15 border border-white/30' : 'bg-white/5 hover:bg-white/10'
                                    )}
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <LazyImage
                                        src={getSafeAvatarUrl(c.avatar, c.title, c.id)}
                                        alt={c.title}
                                        className="w-9 h-9 rounded-full object-cover"
                                      />
                                      <span className="text-xs font-bold text-onmedia truncate">{c.title}</span>
                                    </div>
                                    <span className={cn(
                                      'w-5 h-5 rounded-full border flex items-center justify-center',
                                      selected ? 'bg-[var(--arv-success)] border-[var(--arv-success)] text-onmedia' : 'border-white/30'
                                    )}>
                                      {selected && <Check className="w-3 h-3" />}
                                    </span>
                                  </button>
                                );
                              })}
                          </div>
                        )}
                        {selectedShareTargets.length > 0 && (
                          <button
                            type="button"
                            disabled={sharingVibe}
                            onClick={handleSendDirectShare}
                            className="w-full min-h-[44px] py-2.5 rounded-xl text-onmedia text-xs font-bold disabled:opacity-50 cursor-pointer"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            {sharingVibe ? 'Sending…' : `Send to ${selectedShareTargets.length} Chat${selectedShareTargets.length > 1 ? 's' : ''}`}
                          </button>
                        )}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Owner-only Save to Highlight Sheet */}
              <AnimatePresence>
                {highlightSheetOpen && (
                  <motion.div
                    initial={{ y: '100%' }}
                    animate={{ y: 0 }}
                    exit={{ y: '100%' }}
                    transition={{ type: 'spring', damping: 30, stiffness: 300 }}
                    className={cn(
                      'absolute inset-x-0 bottom-0 z-50 max-h-[70vh] rounded-t-3xl border-t border-white/10 flex flex-col',
                      blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-bg-dark-elevated)_98%,transparent)] backdrop-blur' : 'bg-[var(--arv-bg-dark-elevated)]'
                    )}
                    ref={highlightDialog.dialogRef}
                    onKeyDown={highlightDialog.handleKeyDown}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Save Vibe to Highlight"
                  >
                    <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
                      <div className="flex items-center gap-2 text-onmedia">
                        <Bookmark className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" />
                        <span className="font-bold text-sm">Save to Highlight</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setHighlightSheetOpen(false); setIsPaused(false); }}
                        aria-label="Close save to highlight"
                        className="w-11 h-11 rounded-full bg-white/10 flex items-center justify-center text-onmedia cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="p-4 space-y-4 overflow-y-auto">
                      <form onSubmit={handleCreateAndSaveHighlight} className="flex gap-2">
                        <input
                          type="text"
                          aria-label="New highlight title"
                          value={newHighlightTitle}
                          onChange={(e) => setNewHighlightTitle(e.target.value)}
                          placeholder="New highlight title..."
                          className="flex-1 min-h-[44px] bg-white/10 border border-white/20 rounded-xl px-3.5 py-2 text-sm text-onmedia placeholder:text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] focus:outline-none focus:border-white/50"
                        />
                        <button
                          type="submit"
                          disabled={!newHighlightTitle.trim() || savingHighlight}
                          className="min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold text-onmedia disabled:opacity-50 cursor-pointer"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          {savingHighlight ? 'Saving…' : 'Create'}
                        </button>
                      </form>

                      {highlightsLoading ? (
                        <div className="flex items-center justify-center py-6 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] gap-2 text-xs">
                          <Loader2 className="w-4 h-4 animate-spin" /> Loading Highlights…
                        </div>
                      ) : myHighlights.length === 0 ? (
                        <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] text-center py-4">No existing Highlights yet. Create one above.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {myHighlights.map((hl) => (
                            <button
                              type="button"
                              key={hl.id}
                              disabled={savingHighlight}
                              onClick={() => handleSaveToExistingHighlight(hl.id)}
                              className="w-full min-h-[44px] flex items-center justify-between p-3 rounded-xl bg-white/5 hover:bg-white/10 text-left text-sm text-onmedia transition-colors cursor-pointer"
                            >
                              <span className="font-semibold truncate">{hl.title || hl.name || 'Highlight'}</span>
                              <Plus className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] shrink-0" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ==================== MEMORIES / ARCHIVE MODAL ==================== */}
      <VibeArchiveModal
        open={isCalendarOpen}
        isDark={isDark}
        archive={archive}
        onClose={() => setIsCalendarOpen(false)}
        onRetry={handleOpenArchive}
        onDeleteArchived={handleDeleteArchivedItem}
        onPreviewArchived={handlePreviewArchivedItem}
        onManageHighlights={() => {
          setIsCalendarOpen(false);
          navigate('/profile/highlights');
        }}
      />

      {/* Owner-only delete confirmation */}
      <AnimatePresence>
        {confirmDeleteStory && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[60] arv-media-overlay flex items-center justify-center p-4"
            onClick={() => setConfirmDeleteStory(false)}
          >
            <motion.div
              initial={{ scale: 0.94, y: 16 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.94, y: 16 }}
              onClick={(e) => e.stopPropagation()}
              role="alertdialog"
              aria-label="Delete Vibe confirmation"
              className={cn(
                'w-full max-w-sm rounded-3xl p-6 border shadow-2xl',
                isDark ? 'bg-arv-surface-inset border-white/10 text-onmedia' : 'bg-white border-arv-line text-arv-ink'
              )}
            >
              <h3 className="text-lg font-bold">Delete this Vibe?</h3>
              <p className={cn('text-sm mt-1.5', isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]' : 'text-arv-ink-secondary')}>
                This removes the Vibe from your active feed immediately.
              </p>
              <div className="flex gap-3 mt-5">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteStory(false)}
                  className={cn(
                    'flex-1 min-h-[44px] py-3 rounded-2xl font-bold text-sm cursor-pointer',
                    isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                  )}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => { setConfirmDeleteStory(false); await handleDeleteStory(); }}
                  disabled={deletingStory}
                  className="flex-1 min-h-[44px] py-3 rounded-2xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia font-bold text-sm disabled:opacity-50 cursor-pointer"
                >
                  Delete
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
