import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/MessagingScreen.jsx

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import { getAdaptiveTuning, getDeviceCapabilities } from '../utils/deviceCapabilities.js';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { pickDisplayName } from '../services/profileReadModel.js';
import { getLevelInfo, getRankTitle } from '../shared/levelConfig.cjs';
import ErrorState from '../design-system/ErrorState.jsx';
import {
  Search,
  Plus,
  Pin,
  Bell,
  BellOff,
  CheckCircle2,
  Users,
  User,
  Radio,
  Archive,
  ArchiveRestore,
  Inbox,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Settings,
  X,
  Image as ImageIcon,
  Video,
  Music,
  Mic,
  Paperclip,
  Loader2,
  EyeOff,
  Gift,
  Sparkles,
  UserPlus,
  Check,
  CheckCheck,
  Ban,
  Link2,
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  Trash2,
  ExternalLink,
} from 'lucide-react';
import { LazyImage } from '../components/Shared/LazyImage';
import { listDraftConversationMap, clearScopedDraft, toEpochMs, sanitizeExternalUrl } from '../config/messagingContracts.js';
import {
  patchWarmConversationPreview,
  patchWarmConversationUnread,
  readWarmCallHistory,
  readWarmConversations,
  writeWarmCallHistory,
  writeWarmConversations,
} from '../utils/localContentCache.js';
import { ConversationsSkeleton } from '../components/UI/Skeleton.jsx';
import { prefetchRoute } from '../utils/routePrefetcher.js';

function formatInboxTimestamp(ms) {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDate) / (24 * 60 * 60 * 1000));
  if (diffDays <= 0) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) {
    return date.toLocaleDateString([], { weekday: 'short' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function renderHighlightedText(text, query) {
  const source = typeof text === 'string' ? text : '';
  const needle = String(query || '').trim();
  if (!source || !needle) return source;
  const lowerSrc = source.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const matchIdx = lowerSrc.indexOf(lowerNeedle);
  if (matchIdx < 0) return source;
  const before = source.slice(0, matchIdx);
  const matched = source.slice(matchIdx, matchIdx + needle.length);
  const after = source.slice(matchIdx + needle.length);
  return (
    <>
      {before}
      <mark
        className={cn(
          'rounded px-0.5 font-semibold',
          'bg-arvdoul-purple/25 text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
        )}
      >
        {matched}
      </mark>
      {after}
    </>
  );
}

const FILTER_TABS = [
  { id: 'all', label: 'All', icon: Inbox },
  { id: 'unread', label: 'Unread', icon: Mail },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'requests', label: 'Requests', icon: UserPlus },
  { id: 'groups', label: 'Groups', icon: Users },
  { id: 'personal', label: 'Personal', icon: User },
  { id: 'channels', label: 'Channels', icon: Radio },
  { id: 'archived', label: 'Archived', icon: Archive },
];

const ATTACHMENT_LABEL = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  voice: 'Voice note',
  view_once: 'View-once',
  file: 'Attachment',
  gif: 'GIF',
  location: 'Location',
  contact: 'Contact',
  poll: 'Poll',
  call: 'Call',
  link: 'Link',
  shared_content: 'Shared',
  vibe: 'Vibe',
  vibe_reply: 'Vibe reply',
  vibe_share: 'Shared Vibe',
};

const CALLS_LAST_SEEN_PREFIX = 'arvdoul_calls_last_seen_';

function readCallsLastSeenMs(uid) {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return 0;
  try {
    const raw = window.localStorage.getItem(`${CALLS_LAST_SEEN_PREFIX}${uid}`);
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeCallsLastSeenMs(uid, ms) {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return;
  try {
    const safeMs = Number(ms);
    if (Number.isFinite(safeMs) && safeMs > 0) {
      window.localStorage.setItem(`${CALLS_LAST_SEEN_PREFIX}${uid}`, String(safeMs));
    }
  } catch (error) { logIgnored('src/screens/MessagingScreen.jsx:166')(error); /* ignore */ }
}

function mapServiceConversation(c, uid, recentlyReadMs = 0) {
  if (!c) return null;
  const detailsList = Array.isArray(c.participantDetails)
    ? c.participantDetails
    : Object.values(c.participantDetails || {});
  const isAd = Boolean(c.isAd || c.type === 'ad');
  if (isAd) {
    const adAuthor = detailsList[0];
    return {
      id: c.id,
      isAd: true,
      name: c.name || adAuthor?.displayName || 'Sponsored',
      type: 'ad',
      avatar: c.photoURL || adAuthor?.photoURL || null,
      verified: false,
      preview: typeof c.lastMessage?.text === 'string' ? c.lastMessage.text : '',
      ctaText: c.ctaText || c._adData?.ctaText || 'Learn more',
      clickUrl: c.clickUrl || c._adData?.clickUrl || null,
      _adData: c._adData || null,
      attachmentType: null,
      isMissedCall: false,
      time: '',
      unread: Number(c.unreadCount) || 0,
      muted: false,
      pinned: false,
      category: 'personal',
      activeDot: false,
      participantCount: 0,
    };
  }

  const other = detailsList.find((p) => p && (p.id || p.uid) !== uid);
  // Legacy conversations stored `lastMessage` as a plain string. Treat it as
  // text only; the row must not read "No messages yet" beside a real timestamp.
  const lastMessageIsLegacyText = typeof c.lastMessage === 'string';
  const lastMsg = lastMessageIsLegacyText ? { text: c.lastMessage } : (c.lastMessage || {});
  const isGroup = c.type === 'group';
  const isChannel = c.type === 'channel';
  const otherUid = other?.id || other?.uid || null;
  const otherName = pickDisplayName(
    [c.title, c.name, other?.displayName, other?.name, other?.username],
    {
      fallback: isGroup
        ? 'Group chat'
        : isChannel
          ? 'Channel'
          : otherUid
            ? `user ${String(otherUid).slice(0, 6)}`
            : 'Direct message',
    }
  );

  const lastRawMs = Math.max(toEpochMs(c.lastActivity), toEpochMs(lastMsg.timestamp));

  const rawXp = other?.experience ?? other?.xp;
  const derivedLevel = rawXp != null
    ? getLevelInfo(rawXp).level
    : (typeof other?.level === 'number' && other.level > 0 ? other.level : null);
  const peerLevel = !isGroup && !isChannel && derivedLevel && derivedLevel > 1 ? derivedLevel : null;
  const peerRank = peerLevel ? getRankTitle(peerLevel) : null;
  const peerId = !isGroup && !isChannel
    ? (other?.id || other?.uid || (c.participants || []).find((p) => p !== uid) || null)
    : null;

  const isOwnLastMessage = Boolean(uid && lastMsg.senderId && lastMsg.senderId === uid);
  let lastMessageRead = false;
  let lastMessageDelivered = false;
  if (isOwnLastMessage && c.lastRead && typeof c.lastRead === 'object') {
    for (const [participantId, ts] of Object.entries(c.lastRead)) {
      if (participantId !== uid && toEpochMs(ts) >= lastRawMs && lastRawMs > 0) {
        lastMessageRead = true;
        break;
      }
    }
  }
  if (isOwnLastMessage && !lastMessageRead && c.lastDelivered && typeof c.lastDelivered === 'object') {
    for (const [participantId, ts] of Object.entries(c.lastDelivered)) {
      if (participantId !== uid && toEpochMs(ts) >= lastRawMs && lastRawMs > 0) {
        lastMessageDelivered = true;
        break;
      }
    }
  }

  const myLastReadMs = Math.max(toEpochMs(c.lastRead?.[uid]), Number(recentlyReadMs) || 0);
  const myLastDeliveredMs = toEpochMs(c.lastDelivered?.[uid]);
  const rawUnread = Number(c.unreadCount) || 0;
  const recentlyArrivedUnread =
    !isOwnLastMessage &&
    !c.disableReadReceipts &&
    rawUnread === 0 &&
    lastRawMs > 0 &&
    lastRawMs > myLastReadMs + 1500 &&
    Date.now() - lastRawMs < 120000;

  const resolvedAttachmentType =
    lastMsg.attachment?.type === 'vibe'
      ? (lastMsg.metadata?.type === 'vibe_reply' ? 'vibe_reply' : 'vibe')
      : (lastMsg.type && lastMsg.type !== 'text' ? lastMsg.type : null);
  const callMetaStatus = String(lastMsg.metadata?.status || '').toLowerCase();
  const isMissedCall = Boolean(
    (lastMsg.type === 'call' || lastMsg.attachment?.type === 'call') &&
    (['missed', 'timed_out'].includes(callMetaStatus) || /missed/i.test(String(lastMsg.text || '')))
  );

  return {
    id: c.id,
    isAd: false,
    peerId,
    peerLevel,
    peerRank,
    name: otherName,
    type: c.type,
    avatar: getSafeAvatarUrl(
      isGroup || isChannel ? c.photoURL || other?.photoURL : other?.photoURL || other?.avatar,
      otherName,
      isGroup || isChannel ? c.id : otherUid
    ),
    verified: Boolean(other?.isVerified),
    preview: lastMessageIsLegacyText ? c.lastMessage : (typeof lastMsg.text === 'string' ? lastMsg.text : ''),
    attachmentType: resolvedAttachmentType,
    isMissedCall,
    isOwnLastMessage,
    lastMessageRead,
    lastMessageDelivered,
    lastActivityMs: lastRawMs,
    myLastDeliveredMs,
    myLastReadMs,
    disableReadReceipts: Boolean(c.disableReadReceipts),
    needsUnreadResync: recentlyArrivedUnread,
    time: formatInboxTimestamp(lastRawMs),
    unread: recentlyArrivedUnread ? 1 : rawUnread,
    muted: Boolean(c.mutedBy?.includes(uid)),
    pinned: Boolean(c.pinnedBy?.includes(uid)),
    category: c.archivedBy?.includes(uid)
      ? 'archived'
      : (c.type === 'group' ? 'groups' : c.type === 'channel' ? 'channels' : 'personal'),
    activeDot: Boolean(c.presenceOnline),
    presenceLastActive: c.presenceLastActive || null,
    participantCount: c.participantCount || c.participants?.length || 2,
  };
}

export default function MessagingScreen({ sidebarMode = false, activeConversationId = null }) {
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled } = useAdaptiveMaterial();
  const searchInputRef = useRef(null);
  const recentlyReadWatermarksRef = useRef(new Map());
  const lastReconciledUnreadAtRef = useRef(0);
  // Ids from the last authoritative page-1 snapshot. A live page-1 update must
  // drop a page-1 conversation that was deleted, while still preserving rows
  // the user explicitly paged in beyond page 1.
  const pageOneIdsRef = useRef(new Set());
  const loadMoreSeqRef = useRef(0);
  const uidRef = useRef(null);
  uidRef.current = user?.uid || null;
  useEffect(() => {
    // Page-one ids and in-flight page loads belong to one viewer.
    pageOneIdsRef.current = new Set();
    loadMoreSeqRef.current += 1;
  }, [user?.uid]);

  const uidSeed = (() => {
    if (user?.uid) return user.uid;
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null) : null;
    } catch {
      return null;
    }
  })();

  const [initialWarmInbox] = useState(() => (uidSeed ? readWarmConversations(uidSeed) : null));
  const hasWarmConversations = Boolean(
    Array.isArray(initialWarmInbox?.conversations) && initialWarmInbox.conversations.length > 0
  );
  const [searchParams] = useSearchParams();
  const [activeFilter, setActiveFilter] = useState(() => {
    const tab = searchParams.get('tab');
    return ['requests', 'calls', 'unread', 'groups', 'personal', 'channels', 'archived'].includes(tab) ? tab : 'all';
  });
  useEffect(() => {
    const tab = searchParams.get('tab');
    if (['requests', 'calls', 'unread', 'groups', 'personal', 'channels', 'archived'].includes(tab)) {
      setActiveFilter(tab);
    }
  }, [searchParams]);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [conversations, setConversations] = useState(() => (
    Array.isArray(initialWarmInbox?.conversations) ? initialWarmInbox.conversations : []
  ));
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [openMenuId, setOpenMenuId] = useState(null);

  const [loadingConversations, setLoadingConversations] = useState(() => !hasWarmConversations);
  const [inboxResolved, setInboxResolved] = useState(() => hasWarmConversations);
  const [conversationsError, setConversationsError] = useState(null);
  const [streamStatus, setStreamStatus] = useState('live');
  const [conversationsNonce, setConversationsNonce] = useState(0);
  const [messageRequests, setMessageRequests] = useState(() => (
    Array.isArray(initialWarmInbox?.messageRequests) ? initialWarmInbox.messageRequests : []
  ));
  const [globalSearchError, setGlobalSearchError] = useState(null);
  const [requestsError, setRequestsError] = useState(null);
  const [requestsNonce, setRequestsNonce] = useState(0);
  const [activeVibeCreators, setActiveVibeCreators] = useState([]);
  const [activeVibesError, setActiveVibesError] = useState(null);
  const activeVibesRequestRef = useRef(0);
  const [activeVibesNonce, setActiveVibesNonce] = useState(0);
  const [callHistory, setCallHistory] = useState(() => (uidSeed ? readWarmCallHistory(uidSeed) || [] : []));
  const [loadingCalls, setLoadingCalls] = useState(false);
  const [callsError, setCallsError] = useState(null);
  const [callsNonce, setCallsNonce] = useState(0);
  const [callsLastSeenMs, setCallsLastSeenMs] = useState(() => (uidSeed ? readCallsLastSeenMs(uidSeed) : 0));
  const [callsProfileMap, setCallsProfileMap] = useState({});
  const [dismissedAdIds, setDismissedAdIds] = useState({});
  const trackedAdImpressionsRef = useRef(new Set());
  const callsPrefetchedUidRef = useRef(null);
  const loadMoreSentinelRef = useRef(null);
  const [globalResults, setGlobalResults] = useState([]);
  const [searchingGlobal, setSearchingGlobal] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [typingMap, setTypingMap] = useState({});
  const [deleteConvTarget, setDeleteConvTarget] = useState(null);
  const deleteConvDialog = useDialogA11y({
    open: Boolean(deleteConvTarget),
    onClose: () => { if (!deletingConv) setDeleteConvTarget(null); },
  });
  const [deletingConv, setDeletingConv] = useState(false);
  const conversationsRef = useRef(conversations);
  const requestsRef = useRef(messageRequests);
  const activeConvRef = useRef(activeConversationId);
  useEffect(() => { conversationsRef.current = conversations; }, [conversations]);
  useEffect(() => { requestsRef.current = messageRequests; }, [messageRequests]);
  useEffect(() => {
    activeConvRef.current = activeConversationId;
    if (activeConversationId) {
      recentlyReadWatermarksRef.current.set(activeConversationId, Date.now());
    }
  }, [activeConversationId]);

  const ownActiveVibe = useMemo(
    () => (user?.uid ? activeVibeCreators.find((v) => v.userId === user.uid) || null : null),
    [activeVibeCreators, user?.uid]
  );
  const otherVibeCreators = useMemo(
    () => (user?.uid ? activeVibeCreators.filter((v) => v.userId !== user.uid) : activeVibeCreators),
    [activeVibeCreators, user?.uid]
  );

  const vibeAuthorIds = useMemo(
    () => new Set(activeVibeCreators.map((v) => v.userId)),
    [activeVibeCreators]
  );

  // Unified top strip: combines active Vibe creators AND online/recent direct friends
  // (Messenger/WhatsApp style) instead of Vibes alone.
  const topStripPeers = useMemo(() => {
    const byUid = new Map();
    for (const creator of otherVibeCreators) {
      if (!creator?.userId || creator.userId === user?.uid) continue;
      byUid.set(creator.userId, {
        userId: creator.userId,
        name: creator.name,
        avatar: creator.avatar,
        hasVibe: true,
        hasUnseenVibe: Boolean(creator.hasUnseen),
        isOnline: false,
        conversation: null,
      });
    }
    for (const conv of conversations) {
      if (conv?.isAd || conv?.type !== 'direct' || !conv?.peerId || conv.peerId === user?.uid) continue;
      if (conv.category === 'archived') continue;
      const existing = byUid.get(conv.peerId);
      if (existing) {
        existing.isOnline = Boolean(existing.isOnline || conv.activeDot);
        existing.conversation = conv;
        if (!existing.avatar && conv.avatar) existing.avatar = conv.avatar;
      } else {
        byUid.set(conv.peerId, {
          userId: conv.peerId,
          name: conv.name,
          avatar: conv.avatar,
          hasVibe: false,
          hasUnseenVibe: false,
          isOnline: Boolean(conv.activeDot),
          conversation: conv,
        });
      }
    }
    return Array.from(byUid.values())
      .sort((a, b) => {
        const score = (p) =>
          (p.hasUnseenVibe && p.isOnline ? 4 : 0) +
          (p.isOnline ? 3 : 0) +
          (p.hasUnseenVibe ? 2 : 0) +
          (p.hasVibe ? 1 : 0);
        return score(b) - score(a);
      })
      .slice(0, 18);
  }, [otherVibeCreators, conversations, user?.uid]);

  const pinnedItems = useMemo(
    () =>
      conversations
        .filter((c) => !c.isAd && c.pinned && c.category !== 'archived')
        .map((c) => ({
          id: c.id,
          type: c.type || 'direct',
          peerId: c.peerId || null,
          name: c.name,
          avatar: c.avatar,
          unread: c.unread || 0,
          verified: Boolean(c.verified),
          activeDot: Boolean(c.activeDot),
          presenceLastActive: c.presenceLastActive || null,
        })),
    [conversations]
  );

  const openConversationWithSeed = useCallback(
    (item) => {
      if (!item?.id) return;
      prefetchRoute('/messages/chat');
      const isDirect = !item.type || item.type === 'direct';
      navigate(`/messages/${item.id}`, {
        state: {
          seedConversation: {
            id: item.id,
            type: item.type || 'direct',
            name: !isDirect ? item.name : undefined,
            photoURL: !isDirect ? item.avatar : undefined,
            isActive: true,
            ...(item.peerId ? {
              participants: [user?.uid, item.peerId].filter(Boolean),
              presenceOnline: Boolean(item.activeDot),
              presenceLastActive: item.presenceLastActive || null,
              participantDetails: {
                [item.peerId]: {
                  uid: item.peerId,
                  displayName: item.name,
                  photoURL: item.avatar,
                  isVerified: Boolean(item.verified),
                },
              },
            } : {}),
          },
        },
      });
    },
    [navigate, user?.uid]
  );

  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => sum + (!c.isAd && c.category !== 'archived' ? c.unread : 0), 0),
    [conversations]
  );

  const [, setDraftVersion] = useState(0);
  const lastInboxLoadRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    let unsubscribeLive = null;
    let fallbackTimer = null;
    let initialSnapshotReceived = false;
    let unreadResyncTimer = null;
    lastInboxLoadRef.current = 0;
    const warmSnapshotOnMount = user?.uid ? readWarmConversations(user.uid) : null;
    const hasWarmOnMount = Boolean(
      Array.isArray(warmSnapshotOnMount?.conversations) && warmSnapshotOnMount.conversations.length > 0
    );
    if (user?.uid) {
      setConversationsError(null);
      if (conversationsRef.current.length === 0 && !hasWarmOnMount) {
        setInboxResolved(false);
        setLoadingConversations(true);
      }
    }
    const applyServerConversations = (rawList, { hasMore: nextHasMore, nextCursor: cursor, merge = false, fromCache = false } = {}) => {
      if (cancelled || !user?.uid) return;
      const incomingEmptyCache = Boolean(fromCache && (!rawList || rawList.length === 0));
      if (!incomingEmptyCache) {
        initialSnapshotReceived = true;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
      }
      const mapped = (rawList || []).map((c) => {
        const readMark = recentlyReadWatermarksRef.current.get(c.id) || 0;
        const item = mapServiceConversation(c, user.uid, readMark);
        if (activeConvRef.current && item.id === activeConvRef.current) {
          return { ...item, unread: 0, needsUnreadResync: false };
        }
        return item;
      });
      // The live inbox subscription only carries page 1. Once the user has
      // loaded later pages, replacing the list and resetting the cursor throws
      // that work away, so merge page-1 updates into the existing list instead.
      // Only rows that were not part of the previous page 1 may be preserved:
      // appending every missing row would resurrect a deleted page-1 thread.
      const existing = conversationsRef.current;
      const firstPageIds = new Set(mapped.map((c) => c.id));
      const previousPageOneIds = pageOneIdsRef.current;
      const preservePagination = merge
        && existing.length > mapped.length
        && nextHasMore !== false
        && Boolean(cursor);
      let nextList = mapped;
      if (preservePagination) {
        nextList = [
          ...mapped,
          ...existing.filter((c) => !firstPageIds.has(c.id) && !previousPageOneIds.has(c.id)),
        ];
      }
      if (incomingEmptyCache && existing.length > 0) {
        // Keep warm cached rows while waiting for authoritative server snapshot
        return;
      }
      if (incomingEmptyCache) {
        // Do not flash "No conversations yet" on an empty local cache snapshot while server sync is in flight
        return;
      }
      pageOneIdsRef.current = firstPageIds;
      conversationsRef.current = nextList;
      setConversations(nextList);
      if (typeof nextHasMore === 'boolean' && !preservePagination) {
        setHasMore(Boolean(nextHasMore && cursor));
        setNextCursor(cursor || null);
      }
      setConversationsError(null);
      setInboxResolved(true);
      setLoadingConversations(false);
      writeWarmConversations(user.uid, { conversations: nextList, messageRequests: requestsRef.current });

      // Reconcile sharded user_unread_totals drift on authoritative full-inbox snapshots
      if (!fromCache && nextHasMore === false && Date.now() - lastReconciledUnreadAtRef.current > 60000) {
        lastReconciledUnreadAtRef.current = Date.now();
        const authoritativeTotal = nextList.reduce(
          (sum, c) => sum + (!c.isAd && c.category !== 'archived' ? (Number(c.unread) || 0) : 0),
          0
        );
        import('../services/messagesService.js')
          .then(({ getMessagingService }) => getMessagingService().reconcileTotalUnread?.(user.uid, authoritativeTotal))
          .catch(logIgnored('src/screens/MessagingScreen.jsx:reconcileUnread'));
      }

      // Real-time inbox delivery receipt ack for newly arrived inbound messages
      const deliverTargets = mapped
        .filter(
          (item) =>
            !item.isAd &&
            !item.isOwnLastMessage &&
            !item.disableReadReceipts &&
            item.lastActivityMs > 0 &&
            item.lastActivityMs > (item.myLastDeliveredMs || 0)
        )
        .slice(0, 4);
      if (deliverTargets.length > 0) {
        import('../services/messagesService.js')
          .then(({ getMessagingService }) => {
            const svc = getMessagingService();
            deliverTargets.forEach((item) => {
              svc.markConversationDelivered?.(item.id, user.uid).catch(logIgnored('src/screens/MessagingScreen.jsx:deliverAck'));
            });
          })
          .catch(logIgnored('src/screens/MessagingScreen.jsx:deliverImport'));
      }

      // Single delayed unread shard reconciliation when an incoming message arrives
      // before the onMessageCreated Cloud Function finishes incrementing unread_counters.
      const resyncIds = mapped.filter((item) => item.needsUnreadResync).map((item) => item.id).slice(0, 8);
      if (resyncIds.length > 0) {
        if (unreadResyncTimer) clearTimeout(unreadResyncTimer);
        unreadResyncTimer = setTimeout(async () => {
          if (cancelled || !user?.uid) return;
          try {
            const { getMessagingService } = await import('../services/messagesService.js');
            const svc = getMessagingService();
            if (typeof svc.getUnreadCountsForUser !== 'function') return;
            const unreadMap = await svc.getUnreadCountsForUser(user.uid, resyncIds);
            if (cancelled || !(unreadMap instanceof Map) || unreadMap.size === 0) return;
            setConversations((prev) => {
              const updated = prev.map((c) => {
                if (!unreadMap.has(c.id)) return c;
                if (activeConvRef.current && c.id === activeConvRef.current) return { ...c, unread: 0, needsUnreadResync: false };
                const serverVal = Number(unreadMap.get(c.id)) || 0;
                return { ...c, unread: serverVal, needsUnreadResync: false };
              });
              writeWarmConversations(user.uid, { conversations: updated, messageRequests: requestsRef.current });
              return updated;
            });
          } catch (e) {
            logIgnored('src/screens/MessagingScreen.jsx:unreadResync')(e);
          }
        }, 1500);
      }
    };
    const load = async (force = false) => {
      if (!user?.uid) {
        if (!authLoading) {
          setInboxResolved(true);
          setLoadingConversations(false);
        }
        return;
      }
      const now = Date.now();
      if (!force && lastInboxLoadRef.current > 0 && now - lastInboxLoadRef.current < 30000) {
        return;
      }
      lastInboxLoadRef.current = now;
      const warm = readWarmConversations(user.uid);
      const warmHasRows = Boolean(warm && Array.isArray(warm.conversations) && warm.conversations.length > 0);
      if (warmHasRows && conversationsRef.current.length === 0) {
        setConversations(warm.conversations);
        setInboxResolved(true);
        setLoadingConversations(false);
      }
      try {
        if (conversationsRef.current.length === 0 && !warmHasRows) {
          setLoadingConversations(true);
        }
        setConversationsError(null);
        const { getMessagingService } = await import('../services/messagesService.js');
        const res = await getMessagingService().getUserConversations(user.uid, { cacheFirst: false, limit: 50 });
        if (cancelled) return;
        applyServerConversations(res.conversations || [], { hasMore: res.hasMore, nextCursor: res.nextCursor });
        setStreamStatus((prev) => (prev === 'reconnecting' ? 'live' : prev));
      } catch (err) {
        if (!cancelled && conversationsRef.current.length === 0) {
          const rawMsg = String(err?.message || '');
          const rawCode = String(err?.code || '').toLowerCase();
          const isIndexErr = rawCode.includes('failed-precondition') || rawMsg.toLowerCase().includes('requires an index') || rawMsg.toLowerCase().includes('index');
          setConversationsError(isIndexErr ? 'Messages are syncing. Tap Retry to refresh.' : (rawMsg || 'Could not load your conversations.'));
          setConversations([]);
          setInboxResolved(true);
        }
      } finally {
        if (!cancelled) {
          setLoadingConversations(false);
        }
      }
    };

    if (user?.uid) {
      prefetchRoute('/messages/new');
      prefetchRoute('/messages/chat');
      const warm = warmSnapshotOnMount;
      if (warm) {
        if (conversationsRef.current.length === 0 && Array.isArray(warm.conversations) && warm.conversations.length > 0) {
          setConversations(warm.conversations);
          setInboxResolved(true);
          setLoadingConversations(false);
        }
        if (requestsRef.current.length === 0 && Array.isArray(warm.messageRequests)) {
          setMessageRequests(warm.messageRequests);
        }
      }
      import('../services/messagesService.js')
        .then(({ getMessagingService }) => {
          if (cancelled) return;
          const svc = getMessagingService();
          if (typeof svc.subscribeToUserConversations === 'function') {
            unsubscribeLive = svc.subscribeToUserConversations(
              user.uid,
              (payload) => {
                if (cancelled) return;
                if (!payload?.success) {
                  setStreamStatus(payload?.state === 'reconnecting' ? 'reconnecting' : 'error');
                  if (!initialSnapshotReceived) {
                    load(true);
                    return;
                  }
                  if (conversationsRef.current.length === 0 && payload?.error) {
                    const rawErr = String(payload.error || '');
                    const lowerErr = rawErr.toLowerCase();
                    setConversationsError(
                      lowerErr.includes('requires an index') || lowerErr.includes('failed-precondition')
                        ? 'Messages are syncing. Tap Retry to refresh.'
                        : rawErr
                    );
                    setLoadingConversations(false);
                  }
                  return;
                }
                setStreamStatus('live');
                applyServerConversations(payload.conversations || [], {
                  hasMore: payload.hasMore,
                  nextCursor: payload.nextCursor,
                  merge: true,
                  fromCache: Boolean(payload.fromCache),
                });
              },
              { limit: 50 }
            );
            fallbackTimer = setTimeout(() => {
              if (!cancelled && !initialSnapshotReceived) {
                load(true);
              }
            }, 3500);
          } else {
            load(true);
          }
        })
        .catch((err) => {
          __log.warn('Live inbox subscription setup failed:', err?.message || err);
          if (!cancelled) load(true);
        });
    } else if (!authLoading) {
      setInboxResolved(true);
      setLoadingConversations(false);
    }

    const lastPresenceRefreshRef = { current: 0 };
    const refreshInboxPresence = async () => {
      if (!user?.uid) return;
      const now = Date.now();
      if (now - lastPresenceRefreshRef.current < 20000) return;
      lastPresenceRefreshRef.current = now;
      const peerIds = [...new Set(
        conversationsRef.current
          .filter((c) => !c.isAd && c.type === 'direct' && c.peerId)
          .map((c) => c.peerId)
      )].slice(0, 30);
      if (peerIds.length === 0) return;
      try {
        const { getSocialGraphService } = await import('../services/socialGraphService.js');
        const pMap = await getSocialGraphService().getPresenceMap(peerIds, { force: true });
        if (cancelled || !(pMap instanceof Map)) return;
        setConversations((prev) =>
          prev.map((c) => {
            if (!c.peerId || !pMap.has(c.peerId)) return c;
            const entry = pMap.get(c.peerId);
            const nextOnline = Boolean(entry?.isOnline);
            const nextLast = entry?.lastActive || null;
            if (Boolean(c.activeDot) === nextOnline && c.presenceLastActive === nextLast) return c;
            return { ...c, activeDot: nextOnline, presenceLastActive: nextLast };
          })
        );
      } catch (error) { logIgnored('src/screens/MessagingScreen.jsx:802')(error); /* keep cached presence */ }
    };

    let lastFocusRefreshAt = 0;
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastFocusRefreshAt >= 12000) {
          lastFocusRefreshAt = now;
          if (!unsubscribeLive) {
            load(false);
          }
        }
        void refreshInboxPresence();
      }
    };
    const handleReadSync = (event) => {
      const readConvId = event?.detail?.conversationId;
      if (user?.uid && readConvId) {
        recentlyReadWatermarksRef.current.set(readConvId, Date.now());
        patchWarmConversationUnread(user.uid, readConvId, 0);
        setConversations((prev) =>
          prev.map((c) => (c.id === readConvId ? { ...c, unread: 0, needsUnreadResync: false } : c))
        );
        if (event?.type === 'arvdoul:messages-read') return;
      }
      load(false);
    };
    const handleMessageSent = (event) => {
      const detail = event?.detail;
      if (!user?.uid || !detail?.conversationId) {
        load(true);
        return;
      }
      clearScopedDraft(user.uid, detail.conversationId);
      setDraftVersion((v) => v + 1);
      patchWarmConversationPreview(user.uid, detail.conversationId, {
        preview: detail.preview,
        type: detail.type,
        senderId: user.uid,
        timestamp: detail.timestamp,
      });
      const existsInState = conversationsRef.current.some((c) => c.id === detail.conversationId);
      if (!existsInState) {
        load(true);
        return;
      }
      setConversations((prev) => {
        const idx = prev.findIndex((c) => c.id === detail.conversationId);
        if (idx < 0) return prev;
        const target = prev[idx];
        const tsDate = detail.timestamp ? new Date(detail.timestamp) : new Date();
        const tsMs = !Number.isNaN(tsDate.getTime()) ? tsDate.getTime() : Date.now();
        const nextItem = {
          ...target,
          preview: typeof detail.preview === 'string' ? detail.preview : target.preview,
          attachmentType:
            detail.type && detail.type !== 'text'
              ? detail.type
              : (detail.type === 'text' ? null : target.attachmentType),
          time: formatInboxTimestamp(tsMs) || target.time,
          lastActivityMs: tsMs,
          unread: 0,
          isOwnLastMessage: true,
          lastMessageRead: false,
          lastMessageDelivered: false,
        };
        const reordered = [nextItem, ...prev.slice(0, idx), ...prev.slice(idx + 1)];
        writeWarmConversations(user.uid, { conversations: reordered, messageRequests: requestsRef.current });
        return reordered;
      });
    };
    const handleDraftChanged = (event) => {
      if (!user?.uid || !event?.detail?.uid || event.detail.uid === user.uid) {
        setDraftVersion((v) => v + 1);
      }
    };
    const handleConvDeleted = (event) => {
      const deletedId = event?.detail?.conversationId;
      if (!user?.uid || !deletedId) return;
      setConversations((prev) => {
        const next = prev.filter((c) => c.id !== deletedId);
        conversationsRef.current = next;
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('arvdoul:messages-read', handleReadSync);
    window.addEventListener('arvdoul:conversation-updated', handleReadSync);
    window.addEventListener('arvdoul:message-sent', handleMessageSent);
    window.addEventListener('arvdoul:draft-changed', handleDraftChanged);
    window.addEventListener('arvdoul:conversation_deleted', handleConvDeleted);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (unreadResyncTimer) clearTimeout(unreadResyncTimer);
      if (typeof unsubscribeLive === 'function') unsubscribeLive();
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('arvdoul:messages-read', handleReadSync);
      window.removeEventListener('arvdoul:conversation-updated', handleReadSync);
      window.removeEventListener('arvdoul:message-sent', handleMessageSent);
      window.removeEventListener('arvdoul:draft-changed', handleDraftChanged);
      window.removeEventListener('arvdoul:conversation_deleted', handleConvDeleted);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [user?.uid, authLoading, conversationsNonce]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    let cancelled = false;
    const loadRequests = async () => {
      setRequestsError(null);
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        const res = await getMessagingService().getMessageRequests(user.uid, { limit: 20 });
        if (!cancelled) {
          const nextRequests = res?.requests || [];
          setMessageRequests(nextRequests);
          writeWarmConversations(user.uid, { conversations: conversationsRef.current, messageRequests: nextRequests });
        }
      } catch (err) {
        __log.warn('Failed to load message requests:', err);
        if (!cancelled) {
          setRequestsError('Could not load message requests. Nothing was approved.');
          if (requestsRef.current.length === 0) setMessageRequests([]);
        }
      }
    };
    loadRequests();
    return () => {
      cancelled = true;
    };
  }, [user?.uid, requestsNonce]);

  const handleLoadMore = useCallback(async () => {
    if (!user?.uid || !nextCursor || loadingMore) return;
    const seq = ++loadMoreSeqRef.current;
    const requestedUid = user.uid;
    setLoadingMore(true);
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      const res = await getMessagingService().getUserConversations(requestedUid, {
        cacheFirst: false,
        limit: 50,
        startAfter: nextCursor,
      });
      if (seq !== loadMoreSeqRef.current || uidRef.current !== requestedUid) return;
      const incoming = (res.conversations || []).map((c) =>
        mapServiceConversation(c, requestedUid, recentlyReadWatermarksRef.current.get(c.id) || 0)
      );
      setConversations((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.id)) merged.push(item);
        }
        conversationsRef.current = merged;
        writeWarmConversations(requestedUid, { conversations: merged, messageRequests: requestsRef.current });
        return merged;
      });
      setHasMore(Boolean(res.hasMore && res.nextCursor));
      setNextCursor(res.nextCursor || null);
    } catch (err) {
      if (seq !== loadMoreSeqRef.current) return;
      const rawErr = String(err?.message || '');
      toast.error(rawErr.toLowerCase().includes('index') ? 'Messages are syncing. Please retry.' : (rawErr || 'Could not load more conversations'));
    } finally {
      if (seq === loadMoreSeqRef.current) setLoadingMore(false);
    }
  }, [user?.uid, nextCursor, loadingMore]);

  const handleTogglePin = useCallback(
    async (conversationId, currentlyPinned) => {
      if (!user?.uid) return;
      setOpenMenuId(null);
      setConversations((prev) => {
        const next = prev.map((c) => (c.id === conversationId ? { ...c, pinned: !currentlyPinned } : c));
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        if (currentlyPinned) await getMessagingService().unpinConversation(conversationId, user.uid);
        else await getMessagingService().pinConversation(conversationId, user.uid);
        toast.success(currentlyPinned ? 'Conversation unpinned' : 'Conversation pinned');
      } catch (err) {
        setConversations((prev) => {
          const rolledBack = prev.map((c) => (c.id === conversationId ? { ...c, pinned: currentlyPinned } : c));
          writeWarmConversations(user.uid, { conversations: rolledBack, messageRequests: requestsRef.current });
          return rolledBack;
        });
        toast.error(err?.message || 'Could not update pin');
      }
    },
    [user?.uid]
  );

  const handleToggleMute = useCallback(
    async (conversationId, currentlyMuted) => {
      if (!user?.uid) return;
      setOpenMenuId(null);
      setConversations((prev) => {
        const next = prev.map((c) => (c.id === conversationId ? { ...c, muted: !currentlyMuted } : c));
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        if (currentlyMuted) await getMessagingService().unmuteConversation(conversationId, user.uid);
        else await getMessagingService().muteConversation(conversationId, user.uid);
        toast.success(currentlyMuted ? 'Notifications unmuted' : 'Notifications muted');
      } catch (err) {
        setConversations((prev) => {
          const rolledBack = prev.map((c) => (c.id === conversationId ? { ...c, muted: currentlyMuted } : c));
          writeWarmConversations(user.uid, { conversations: rolledBack, messageRequests: requestsRef.current });
          return rolledBack;
        });
        toast.error(err?.message || 'Could not update mute setting');
      }
    },
    [user?.uid]
  );

  const handleToggleArchive = useCallback(
    async (conversationId, currentlyArchived, originalType) => {
      if (!user?.uid) return;
      setOpenMenuId(null);
      const nextCategory = currentlyArchived
        ? originalType === 'group'
          ? 'groups'
          : originalType === 'channel'
            ? 'channels'
            : 'personal'
        : 'archived';
      const prevCategory = currentlyArchived
        ? 'archived'
        : originalType === 'group'
          ? 'groups'
          : originalType === 'channel'
            ? 'channels'
            : 'personal';

      setConversations((prev) => {
        const next = prev.map((c) => (c.id === conversationId ? { ...c, category: nextCategory } : c));
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        if (currentlyArchived) await getMessagingService().unarchiveConversation(conversationId, user.uid);
        else await getMessagingService().archiveConversation(conversationId, user.uid);
        toast.success(currentlyArchived ? 'Moved back to inbox' : 'Conversation archived');
      } catch (err) {
        setConversations((prev) => {
          const rolledBack = prev.map((c) => (c.id === conversationId ? { ...c, category: prevCategory } : c));
          writeWarmConversations(user.uid, { conversations: rolledBack, messageRequests: requestsRef.current });
          return rolledBack;
        });
        toast.error(err?.message || 'Could not update archive state');
      }
    },
    [user?.uid]
  );

  const handleRequestResponse = useCallback(
    async (requestId, accept) => {
      if (!user?.uid) return;
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        const res = await getMessagingService().respondToMessageRequest(requestId, user.uid, accept);
        setMessageRequests((prev) => {
          const nextReqs = prev.filter((r) => r.id !== requestId);
          writeWarmConversations(user.uid, { conversations: conversationsRef.current, messageRequests: nextReqs });
          return nextReqs;
        });
        if (res?.success && res.accepted && res.conversationId) {
          toast.success('Request accepted');
          navigate(`/messages/${res.conversationId}`);
        } else {
          toast.info('Request declined');
        }
      } catch (err) {
        toast.error(err?.message || 'Could not respond to request');
      }
    },
    [user?.uid, navigate]
  );

  const handleBlockRequester = useCallback(
    async (req) => {
      if (!user?.uid || !req?.senderId) return;
      try {
        const [{ getUserService }, { getMessagingService }] = await Promise.all([
          import('../services/userService.js'),
          import('../services/messagesService.js'),
        ]);
        await getUserService().blockUser(user.uid, req.senderId);
        await getMessagingService().respondToMessageRequest(req.id, user.uid, false).catch(logIgnored('src/screens/MessagingScreen.jsx:604'));
        setMessageRequests((prev) => prev.filter((r) => r.id !== req.id));
        toast.success('Sender blocked and request removed');
      } catch (err) {
        toast.error(err?.message || 'Could not block sender');
      }
    },
    [user?.uid]
  );

  const handleMarkSingleRead = useCallback(
    async (conversationId) => {
      if (!user?.uid || !conversationId) return;
      setOpenMenuId(null);
      recentlyReadWatermarksRef.current.set(conversationId, Date.now());
      patchWarmConversationUnread(user.uid, conversationId, 0);
      setConversations((prev) => {
        const next = prev.map((c) => (c.id === conversationId ? { ...c, unread: 0, needsUnreadResync: false } : c));
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        await getMessagingService().markConversationAsRead(conversationId, user.uid);
      } catch (err) {
        toast.error(err?.message || 'Could not mark conversation as read');
      }
    },
    [user?.uid]
  );

  const handleMarkSingleUnread = useCallback(
    async (conversationId) => {
      if (!user?.uid || !conversationId) return;
      setOpenMenuId(null);
      recentlyReadWatermarksRef.current.delete(conversationId);
      setConversations((prev) => {
        const next = prev.map((c) => (c.id === conversationId ? { ...c, unread: Math.max(1, Number(c.unread) || 0) } : c));
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        await getMessagingService().markConversationAsUnread(conversationId, user.uid);
      } catch (err) {
        toast.error(err?.message || 'Could not mark conversation as unread');
      }
    },
    [user?.uid]
  );

  const handleRequestDeleteConversation = useCallback(
    (item) => {
      if (!item?.id) return;
      setOpenMenuId(null);
      setDeleteConvTarget(item);
    },
    []
  );

  const handleConfirmDeleteConversation = useCallback(
    async () => {
      const target = deleteConvTarget;
      if (!user?.uid || !target?.id || deletingConv) return;
      setDeletingConv(true);
      const prevSnapshot = conversationsRef.current;
      setConversations((prev) => {
        const next = prev.filter((c) => c.id !== target.id);
        conversationsRef.current = next;
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        await getMessagingService().deleteConversation(target.id, user.uid);
        toast.success('Chat deleted');
        setDeleteConvTarget(null);
        if (activeConvRef.current === target.id) {
          navigate('/messages');
        }
      } catch (err) {
        conversationsRef.current = prevSnapshot;
        setConversations(prevSnapshot);
        writeWarmConversations(user.uid, { conversations: prevSnapshot, messageRequests: requestsRef.current });
        toast.error(err?.message || 'Could not delete chat');
      } finally {
        setDeletingConv(false);
      }
    },
    [deleteConvTarget, deletingConv, user?.uid, navigate]
  );

  const draftMap = useMemo(
    () => (user?.uid ? listDraftConversationMap(user.uid) : {}),
    [user?.uid]
  );

  const filteredConversations = useMemo(() => {
    if (activeFilter === 'requests' || activeFilter === 'calls') return [];
    const filtered = conversations.filter((item) => {
      if (item.isAd) {
        return !dismissedAdIds[item.id] && activeFilter === 'all' && !searchQuery.trim() && !pinnedOnly;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = item.name.toLowerCase().includes(q);
        const matchesPreview = item.preview?.toLowerCase().includes(q);
        if (!matchesName && !matchesPreview) return false;
      }
      if (pinnedOnly && !item.pinned) return false;
      if (activeFilter === 'unread') return item.unread > 0 && item.category !== 'archived';
      if (activeFilter === 'groups') return item.category === 'groups';
      if (activeFilter === 'personal') return item.category === 'personal';
      if (activeFilter === 'channels') return item.category === 'channels';
      if (activeFilter === 'archived') return item.category === 'archived';
      if (activeFilter === 'all') return item.category !== 'archived';
      return true;
    });

    return filtered.sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
      const msA = Number(a.lastActivityMs) || 0;
      const msB = Number(b.lastActivityMs) || 0;
      if (msA > 0 || msB > 0) return msB - msA;
      return 0;
    });
  }, [conversations, searchQuery, activeFilter, pinnedOnly, dismissedAdIds]);

  const handleTrackInboxAdImpression = useCallback((adItem) => {
    const adId = adItem?._adData?.adId || adItem?.id;
    if (!adId || trackedAdImpressionsRef.current.has(adId)) return;
    trackedAdImpressionsRef.current.add(adId);
    const placement = adItem?._adData?.placement || 'messages';
    import('../services/advertisingService.js')
      .then(({ advertisingService }) => {
        advertisingService?.recordAdDeliveryEvent?.(
          adItem?._adData?.campaignId || adId,
          'impression',
          placement,
          user?.uid
        )?.catch?.(logIgnored('src/screens/MessagingScreen.jsx:adImpression'));
      })
      .catch(logIgnored('src/screens/MessagingScreen.jsx:1081'));
  }, [user?.uid]);

  useEffect(() => {
    const visibleAds = filteredConversations.filter((c) => c.isAd);
    visibleAds.forEach((ad) => handleTrackInboxAdImpression(ad));
  }, [filteredConversations, handleTrackInboxAdImpression]);

  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !hasMore || loadingMore || loadingConversations || typeof IntersectionObserver === 'undefined') {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          handleLoadMore();
        }
      },
      { rootMargin: '160px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, loadingConversations, handleLoadMore]);

  const handleOpenInboxAd = useCallback((adItem) => {
    const adId = adItem?._adData?.adId || adItem?.id;
    const placement = adItem?._adData?.placement || 'messages';
    import('../services/advertisingService.js')
      .then(({ advertisingService }) => {
        advertisingService?.recordAdDeliveryEvent?.(
          adItem?._adData?.campaignId || adId,
          'click',
          placement,
          user?.uid
        )?.catch?.(logIgnored('src/screens/MessagingScreen.jsx:adClick'));
      })
      .catch(logIgnored('src/screens/MessagingScreen.jsx:1081'));

    const rawUrl = String(adItem?.clickUrl || adItem?._adData?.clickUrl || '').trim();
    if (rawUrl.startsWith('/')) {
      navigate(rawUrl);
      return;
    }
    const safeUrl = sanitizeExternalUrl(rawUrl);
    if (safeUrl) {
      const a = document.createElement('a');
      a.href = safeUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.click();
    } else {
      navigate('/ads');
    }
  }, [user?.uid, navigate]);

  // Live RTDB typing indicators for visible top active rows (zero Firestore listeners)
  const typingWatchKey = useMemo(() => {
    const tuning = getAdaptiveTuning();
    const caps = getDeviceCapabilities();
    const maxTypingWatch = (tuning.isLiteMode || caps.saveData || caps.networkQuality === 'poor') ? 4 : 10;
    return filteredConversations
      .filter((c) => !c.isAd && c.category !== 'archived')
      .slice(0, maxTypingWatch)
      .map((c) => c.id)
      .join(',');
  }, [filteredConversations]);

  useEffect(() => {
    if (!user?.uid || !typingWatchKey) {
      setTypingMap({});
      return undefined;
    }
    const ids = typingWatchKey.split(',').filter(Boolean);
    let cancelled = false;
    const unsubs = [];
    import('../services/messagesService.js')
      .then(({ getMessagingService }) => {
        if (cancelled) return;
        const svc = getMessagingService();
        if (typeof svc.subscribeToTyping !== 'function') return;
        ids.forEach((cid) => {
          const unsub = svc.subscribeToTyping(cid, user.uid, (typingData) => {
            if (cancelled) return;
            const active = Boolean(typingData && Object.keys(typingData).length > 0);
            setTypingMap((prev) => {
              if (Boolean(prev[cid]) === active) return prev;
              const next = { ...prev };
              if (active) next[cid] = true;
              else delete next[cid];
              return next;
            });
          });
          if (typeof unsub === 'function') unsubs.push(unsub);
        });
      })
      .catch(logIgnored('src/screens/MessagingScreen.jsx:typingSub'));

    return () => {
      cancelled = true;
      unsubs.forEach((fn) => {
        try { fn(); } catch (error) { logIgnored('src/screens/MessagingScreen.jsx:1333')(error); /* noop */ }
      });
    };
  }, [user?.uid, typingWatchKey]);

  const activeThreadCount = useMemo(
    () => conversations.filter((c) => !c.isAd && c.category !== 'archived').length,
    [conversations]
  );

  const handleMarkAllRead = useCallback(async () => {
    if (!user?.uid || markingAllRead) return;
    const unreadIds = conversationsRef.current
      .filter((c) => !c.isAd && c.category !== 'archived' && c.unread > 0)
      .map((c) => c.id);
    if (unreadIds.length === 0) return;
    setMarkingAllRead(true);
    const nowMs = Date.now();
    unreadIds.forEach((cid) => recentlyReadWatermarksRef.current.set(cid, nowMs));
    const prevSnapshot = conversationsRef.current;
    setConversations((prev) => {
      const next = prev.map((c) => (unreadIds.includes(c.id) ? { ...c, unread: 0, needsUnreadResync: false } : c));
      writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
      return next;
    });
    try {
      const { getMessagingService } = await import('../services/messagesService.js');
      const svc = getMessagingService();
      if (typeof svc.markAllConversationsAsRead !== 'function') {
        throw new Error('Mark-all-read is unavailable');
      }
      const result = await svc.markAllConversationsAsRead(user.uid, unreadIds);
      const failedIds = Array.isArray(result?.failedIds) ? result.failedIds : [];
      if (failedIds.length > 0) {
        const previousUnreadById = new Map(prevSnapshot.map((c) => [c.id, c.unread]));
        failedIds.forEach((cid) => recentlyReadWatermarksRef.current.delete(cid));
        setConversations((prev) => {
          const next = prev.map((c) => (
            failedIds.includes(c.id)
              ? { ...c, unread: previousUnreadById.get(c.id) ?? c.unread, needsUnreadResync: true }
              : c
          ));
          writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
          return next;
        });
        toast.error(`${failedIds.length} conversation${failedIds.length === 1 ? '' : 's'} could not be marked read`);
      } else {
        if (!hasMore) {
          await svc.reconcileTotalUnread?.(user.uid, 0).catch(logIgnored('src/screens/MessagingScreen.jsx:reconcileTotalUnread'));
        }
        toast.success('All conversations marked as read');
      }
    } catch (err) {
      unreadIds.forEach((cid) => recentlyReadWatermarksRef.current.delete(cid));
      const previousById = new Map(prevSnapshot.map((c) => [c.id, c]));
      setConversations((prev) => {
        const next = prev.map((c) => previousById.get(c.id) || c);
        writeWarmConversations(user.uid, { conversations: next, messageRequests: requestsRef.current });
        return next;
      });
      __log.warn('Mark-all-read failed:', err?.message || err);
      toast.error(err?.message || 'Could not mark conversations as read');
    } finally {
      setMarkingAllRead(false);
    }
  }, [user?.uid, markingAllRead, hasMore]);

  useEffect(() => {
    if (!user?.uid) {
      setCallsLastSeenMs(0);
      setCallHistory([]);
      return;
    }
    setCallsLastSeenMs(readCallsLastSeenMs(user.uid));
    const warmCalls = readWarmCallHistory(user.uid);
    if (Array.isArray(warmCalls) && warmCalls.length > 0) {
      setCallHistory(warmCalls);
    }
  }, [user?.uid]);

  const unseenMissedCallsCount = useMemo(() => {
    if (!user?.uid || activeFilter === 'calls') return 0;
    return callHistory.filter((call) => {
      if (!call || call.callerId === user.uid) return false;
      const st = String(call.status || '').toLowerCase();
      if (st !== 'missed' && st !== 'timed_out') return false;
      const ts = toEpochMs(call.endedAt || call.createdAt || call.initiatedAt);
      return ts > callsLastSeenMs;
    }).length;
  }, [callHistory, user?.uid, activeFilter, callsLastSeenMs]);

  // Background check on mount so unseen missed-call badge populates before opening Calls tab
  useEffect(() => {
    if (!user?.uid || activeFilter === 'calls') return undefined;
    if (callsPrefetchedUidRef.current === user.uid) return undefined;
    callsPrefetchedUidRef.current = user.uid;
    let cancelled = false;
    import('../services/callService.js')
      .then(({ getCallService }) => getCallService().getCallHistory(20))
      .then((res) => {
        if (cancelled) return;
        const calls = Array.isArray(res?.calls) ? res.calls : [];
        if (calls.length > 0) {
          setCallHistory(calls);
          writeWarmCallHistory(user.uid, calls);
        }
      })
      .catch(() => { /* best-effort indicator */ });
    return () => { cancelled = true; };
  }, [user?.uid, activeFilter]);

  // Load Call History when Calls tab is selected (warm cache paints immediately; server refreshes)
  useEffect(() => {
    if (activeFilter !== 'calls' || !user?.uid) return undefined;
    let cancelled = false;
    const warmCalls = readWarmCallHistory(user.uid);
    const hasWarmCalls = Array.isArray(warmCalls) && warmCalls.length > 0;
    if (hasWarmCalls && callHistory.length === 0) {
      setCallHistory(warmCalls);
    }
    (async () => {
      if (!hasWarmCalls && callHistory.length === 0) {
        setLoadingCalls(true);
      }
      setCallsError(null);
      try {
        const [{ getCallService }, { getSocialGraphService }] = await Promise.all([
          import('../services/callService.js'),
          import('../services/socialGraphService.js'),
        ]);
        const res = await getCallService().getCallHistory(30);
        if (cancelled) return;
        const calls = Array.isArray(res?.calls) ? res.calls : [];
        setCallHistory(calls);
        writeWarmCallHistory(user.uid, calls);
        const maxCallMs = calls.reduce((acc, c) => (
          Math.max(acc, toEpochMs(c?.endedAt || c?.createdAt || c?.initiatedAt))
        ), Date.now());
        writeCallsLastSeenMs(user.uid, maxCallMs);
        setCallsLastSeenMs(maxCallMs);
        const peerIds = [...new Set(
          calls.flatMap((c) => [c.callerId, ...(Array.isArray(c.calleeIds) ? c.calleeIds : [])])
            .filter((id) => id && id !== user.uid)
        )].slice(0, 30);
        if (peerIds.length > 0) {
          const hydrated = await getSocialGraphService().hydrateProfiles(peerIds, { viewerId: user.uid }).catch(() => []);
          if (!cancelled && hydrated) {
            const nextMap = {};
            if (hydrated instanceof Map) {
              for (const [id, prof] of hydrated.entries()) { if (prof) nextMap[id] = prof; }
            } else if (Array.isArray(hydrated)) {
              for (const prof of hydrated) { if (prof?.id || prof?.uid) nextMap[prof.id || prof.uid] = prof; }
            }
            setCallsProfileMap(nextMap);
          }
        }
      } catch (err) {
        if (!cancelled) {
          const rawErr = String(err?.message || '');
          const lowerErr = rawErr.toLowerCase();
          setCallsError(
            lowerErr.includes('requires an index') || lowerErr.includes('failed-precondition')
              ? 'Call history is syncing. Tap Retry in a moment.'
              : (lowerErr === 'internal' || lowerErr.includes('internal'))
                ? 'Could not refresh call history right now. Tap Retry.'
                : (rawErr || 'Could not load call history')
          );
        }
      } finally {
        if (!cancelled) setLoadingCalls(false);
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFilter, user?.uid, callsNonce]);

  // Global cross-conversation message search (bounded parallel scan over top 8 active threads)
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2 || !user?.uid) {
      setGlobalResults([]);
      setSearchingGlobal(false);
      return undefined;
    }
    let cancelled = false;
    setSearchingGlobal(true);
    setGlobalSearchError(null);
    const timer = setTimeout(async () => {
      try {
        const { getMessagingService } = await import('../services/messagesService.js');
        const svc = getMessagingService();
        if (typeof svc.searchMessagesInConversation !== 'function') {
          if (!cancelled) {
            setGlobalResults([]);
            setGlobalSearchError('Message search is unavailable right now.');
          }
          return;
        }
        const candidates = conversationsRef.current.filter((c) => !c.isAd).slice(0, 8);
        const settled = await Promise.allSettled(
          candidates.map(async (c) => {
            const res = await svc.searchMessagesInConversation(c.id, q, user.uid, { limit: 5, scanLimit: 40 });
            const items = Array.isArray(res?.results) ? res.results : [];
            return items.map((m) => ({
              messageId: m.id,
              conversationId: c.id,
              conversationName: c.name,
              conversationAvatar: c.avatar,
              content: m.content || m.pollQuestion || m.media?.name || '',
              createdAt: m.createdAt,
            }));
          })
        );
        if (cancelled) return;
        const fulfilled = settled.filter((r) => r.status === 'fulfilled');
        if (fulfilled.length === 0 && settled.length > 0) {
          setGlobalSearchError('Message search could not reach your conversations. Try again.');
          setGlobalResults([]);
          return;
        }
        const flat = fulfilled
          .flatMap((r) => r.value)
          .sort((a, b) => {
            const ta = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : new Date(a.createdAt || 0).getTime();
            const tb = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : new Date(b.createdAt || 0).getTime();
            return tb - ta;
          })
          .slice(0, 15);
        setGlobalResults(flat);
      } catch (err) {
        __log.warn('[Inbox] global message search failed', err?.message);
        if (!cancelled) {
          setGlobalResults([]);
          setGlobalSearchError('Message search failed. Check your connection and try again.');
        }
      } finally {
        if (!cancelled) setSearchingGlobal(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, user?.uid]);

  // Desktop keyboard shortcuts (Cmd/Ctrl+K focus search, ArrowUp/Down cycle, Enter open, Esc clear)
  useEffect(() => {
    setFocusedIndex(-1);
  }, [filteredConversations.length, activeFilter]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const el = searchInputRef.current || document.getElementById('message-search-input');
        el?.focus?.();
        return;
      }
      if (e.key === 'Escape') {
        if (openMenuId) setOpenMenuId(null);
        else if (searchQuery) setSearchQuery('');
        setFocusedIndex(-1);
        return;
      }
      const activeTag = document.activeElement?.tagName?.toLowerCase();
      const isTextArea = activeTag === 'textarea';
      const isNonSearchInput = activeTag === 'input' && document.activeElement?.id !== 'message-search-input';
      if (isTextArea || isNonSearchInput || filteredConversations.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedIndex((prev) => (prev + 1) % filteredConversations.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedIndex((prev) => (prev <= 0 ? filteredConversations.length - 1 : prev - 1));
      } else if (e.key === 'Enter' && focusedIndex >= 0 && filteredConversations[focusedIndex]) {
        const target = filteredConversations[focusedIndex];
        if (!target.isAd) {
          e.preventDefault();
          openConversationWithSeed(target);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openMenuId, searchQuery, filteredConversations, focusedIndex, openConversationWithSeed]);

  const quickDesktopContacts = useMemo(
    () => conversations.filter((c) => !c.isAd && c.type === 'direct').slice(0, 6),
    [conversations]
  );

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('arvdoul:inbox_header_state', {
        detail: { totalUnread, activeCount: activeThreadCount, loading: loadingConversations },
      })
    );
  }, [totalUnread, activeThreadCount, loadingConversations]);

  useEffect(() => {
    const onFocusSearch = () => {
      const el = searchInputRef.current || document.getElementById('message-search-input');
      if (el) {
        el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        el.focus?.();
      }
    };
    const onInboxSearchQuery = (e) => {
      if (!sidebarMode) {
        setSearchQuery(typeof e?.detail === 'string' ? e.detail : '');
      }
    };
    window.addEventListener('arvdoul:focus_inbox_search', onFocusSearch);
    window.addEventListener('arvdoul:inbox_search_query', onInboxSearchQuery);
    return () => {
      window.removeEventListener('arvdoul:focus_inbox_search', onFocusSearch);
      window.removeEventListener('arvdoul:inbox_search_query', onInboxSearchQuery);
    };
  }, [sidebarMode]);

  useEffect(() => {
    if (!user?.uid || sidebarMode) {
      setActiveVibeCreators([]);
      return undefined;
    }
    let cancelled = false;
    const loadVibes = async ({ forceRefresh = false } = {}) => {
      const requestId = ++activeVibesRequestRef.current;
      setActiveVibesError(null);
      try {
        const [{ getStoryService }, { getSocialGraphService }] = await Promise.all([
          import('../services/storyService.js'),
          import('../services/socialGraphService.js'),
        ]);
        const res = await getStoryService().getStoriesFeed(user.uid, { cacheFirst: !forceRefresh, limit: 12 });
        if (cancelled) return;
        const groups = (res?.groups || []).filter(
          (g) => g?.userId && Array.isArray(g.stories) && g.stories.length > 0 && !g.stories.every((s) => s.isAd || s.type === 'ad')
        );
        if (groups.length === 0) {
          if (!cancelled && requestId === activeVibesRequestRef.current) {
            setActiveVibeCreators([]);
            setActiveVibesError(null);
          }
          return;
        }
        const ids = groups.map((g) => g.userId);
        const hydratedList = await getSocialGraphService().hydrateProfiles(ids).catch(() => []);
        const profilesMap = new Map((Array.isArray(hydratedList) ? hydratedList : []).map((p) => [p?.uid || p?.id, p]));
        if (cancelled) return;
        const items = groups.map((g) => {
          const p = profilesMap.get(g.userId) || {};
          const name = pickDisplayName([p.displayName, p.name, g.stories[0]?.authorName], {
            fallback: `user ${String(g.userId).slice(0, 6)}`,
          });
          return {
            userId: g.userId,
            name,
            avatar: getSafeAvatarUrl(p.photoURL || g.stories[0]?.authorPhoto, name, g.userId),
            hasUnseen: g.stories.some((s) => !s.seen),
            count: g.stories.length,
          };
        });
        if (!cancelled && requestId === activeVibesRequestRef.current) {
          setActiveVibeCreators(items);
          setActiveVibesError(null);
        }
      } catch (err) {
        __log.warn('Failed to load active vibes in inbox:', err?.message || err);
        if (!cancelled && requestId === activeVibesRequestRef.current) {
          setActiveVibeCreators([]);
          setActiveVibesError('Could not load active Vibes.');
        }
      }
    };
    loadVibes();
    const onVibesUpdated = () => loadVibes({ forceRefresh: true });
    window.addEventListener('arvdoul:vibes_updated', onVibesUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:vibes_updated', onVibesUpdated);
    };
  }, [user?.uid, sidebarMode, activeVibesNonce]);

  return (
    <div className="arv-page flex h-full min-h-0 w-full flex-1 overflow-hidden font-sans">
      {/* Left Conversation List / Sidebar Pane */}
      <div className={`flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col select-none relative pb-24 lg:pb-6 transition-colors duration-150 ${
        sidebarMode
          ? 'w-full'
          : 'w-full lg:w-[360px] lg:flex-none xl:w-[392px] lg:border-r lg:border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:lg:border-white/[0.08]'
      }`}>
        {/* Unified Inbox Header — title bar & search bar omitted when TopAppBar owns top chrome */}
        <header
          className={cn(
            'arv-surface-overlay sticky top-0 z-20 border-b border-arv-line px-4',
            hasTopAppBar && !sidebarMode ? 'pt-2 pb-2.5' : 'pt-3 pb-3'
          )}
        >
          {!hasTopAppBar && (
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    aria-label="Open my profile"
                    onClick={() => navigate('/profile')}
                    className="relative shrink-0 rounded-full p-[2px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    style={{ background: BRAND_GRADIENT }}
                  >
                  <LazyImage
                    src={getSafeAvatarUrl(user?.photoURL, user?.displayName, user?.uid)}
                    alt="My Profile"
                    className={cn(
                      'w-9 h-9 rounded-full object-cover border-2',
                      'border-[var(--arv-canvas)]'
                    )}
                  />
                </button>

                <div className="min-w-0">
                  <h1 className="font-bold text-lg tracking-tight leading-tight truncate">
                    Messages
                  </h1>
                  <p
                    className={cn(
                      'text-xs tabular-nums truncate',
                      'text-arv-ink-muted'
                    )}
                  >
                    {totalUnread > 0
                      ? `${totalUnread} unread`
                      : `${activeThreadCount} conversation${activeThreadCount === 1 ? '' : 's'}`}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {totalUnread > 0 && (
                  <button
                    type="button"
                    disabled={markingAllRead}
                    onClick={handleMarkAllRead}
                    aria-label="Mark all read"
                    title="Mark all conversations as read"
                    className={cn(
                      'min-h-[44px] px-2.5 rounded-2xl text-xs font-semibold flex items-center gap-1 border transition-colors shrink-0 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                    )}
                  >
                    <CheckCheck className="w-4 h-4" aria-hidden="true" />
                    <span className="hidden sm:inline">Mark all read</span>
                  </button>
                )}
                <button
                  type="button"
                  aria-label="New message"
                  onMouseEnter={() => prefetchRoute('/messages/new')}
                  onTouchStart={() => prefetchRoute('/messages/new')}
                  onClick={() => navigate('/messages/new')}
                  className="min-h-[44px] min-w-[44px] px-3.5 rounded-2xl text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm hover:brightness-105 active:scale-[0.98] transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span className="hidden sm:inline">New</span>
                </button>
              </div>
            </div>
          )}

          {hasTopAppBar && sidebarMode && (
            <div className="flex items-center justify-between gap-2.5 mb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm font-black tracking-tight truncate">Chats</h2>
                <span
                  className={cn(
                    'text-[11px] font-semibold px-2 py-0.5 rounded-full tabular-nums',
                    totalUnread > 0
                      ? 'bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                      : 'bg-arv-surface-inset text-arv-ink-secondary'
                  )}
                >
                  {totalUnread > 0 ? `${totalUnread} unread` : activeThreadCount}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {totalUnread > 0 && (
                  <button
                    type="button"
                    disabled={markingAllRead}
                    onClick={handleMarkAllRead}
                    aria-label="Mark all read"
                    title="Mark all as read"
                    className={cn(
                      'min-h-[44px] min-w-[44px] px-2 rounded-xl flex items-center justify-center border transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                    )}
                  >
                    <CheckCheck className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="New message"
                  onMouseEnter={() => prefetchRoute('/messages/new')}
                  onTouchStart={() => prefetchRoute('/messages/new')}
                  onClick={() => navigate('/messages/new')}
                  className="min-h-[44px] min-w-[44px] px-3 rounded-xl text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm hover:brightness-105 active:scale-[0.98] transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span className="sr-only">New conversation</span>
                </button>
              </div>
            </div>
          )}

          {/* Search Input (shown in split-pane sidebar or standalone mode; TopAppBar owns top-level inbox search) */}
          {(!hasTopAppBar || sidebarMode) && (
          <div className="relative">
            <div
              className={cn(
                'flex items-center gap-2 px-3 min-h-[44px] rounded-2xl border transition-colors',
                'bg-[var(--arv-surface-input)] border-arv-line focus-within:border-arvdoul-purple/70'
              )}
            >
              <Search
                className={cn('w-4 h-4 shrink-0', 'text-arv-ink-muted')}
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                aria-label="Search messages, people, groups..."
                id="message-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search conversations..."
                className={cn(
                  'flex-1 bg-transparent text-sm focus:outline-none min-w-0',
                  'text-arv-ink placeholder:text-arv-ink-muted'
                )}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className={cn(
                    'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    'text-arv-ink-muted hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          )}

          {/* Interactive Filter Tabs */}
          <div
            className={cn(
              'flex items-center gap-1.5 overflow-x-auto no-scrollbar',
              (!hasTopAppBar || sidebarMode) ? 'pt-2.5' : 'pt-0.5'
            )}
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            role="tablist"
            aria-label="Filter conversations"
          >
            {FILTER_TABS.map((tab) => {
              const isActive = activeFilter === tab.id;
              const Icon = tab.icon;
              return (
                <button
                  type="button"
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveFilter(tab.id)}
                  className={cn(
                    'min-h-[44px] sm:min-h-[40px] px-3.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-1.5 shrink-0 whitespace-nowrap border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isActive
                      ? 'text-onmedia border-transparent shadow-sm'
                      : 'bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                  )}
                  style={isActive ? { background: BRAND_GRADIENT } : undefined}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {tab.id === 'unread' && totalUnread > 0 && (
                    <span
                      className={cn(
                        'tabular-nums text-[11px] font-bold',
                        isActive ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)]' : 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                      )}
                    >
                      {totalUnread}
                    </span>
                  )}
                  {tab.id === 'calls' && unseenMissedCallsCount > 0 && (
                    <span
                      aria-label={`${unseenMissedCallsCount} missed call${unseenMissedCallsCount === 1 ? '' : 's'}`}
                      className={cn(
                        'min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold tabular-nums inline-flex items-center justify-center',
                        isActive ? 'bg-white/25 text-onmedia' : 'bg-[var(--arv-error)] text-onmedia'
                      )}
                    >
                      {unseenMissedCallsCount}
                    </span>
                  )}
                  {tab.id === 'requests' && messageRequests.length > 0 && (
                    <span
                      className={cn(
                        'tabular-nums text-[11px] font-bold',
                        isActive ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_95%,transparent)]' : 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                      )}
                    >
                      {messageRequests.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </header>

        <div className="px-3 sm:px-4 pt-3 space-y-4">
          {/* Active & Vibes Strip — combines Online/Recent Friends with live Stories/Vibes */}
          {!sidebarMode && user?.uid && (ownActiveVibe || topStripPeers.length > 0 || activeVibesError) && (
            <section aria-label="Active friends and vibes">
              <div className="flex items-center justify-between mb-2 px-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-arv-ink-muted">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                  <span>Active &amp; Vibes</span>
                </div>
                {activeVibeCreators.length > 0 && (
                  <button
                    type="button"
                    onClick={() => navigate('/vibes')}
                    className={cn(
                      'text-xs font-medium rounded-xl px-2.5 py-2 min-h-[44px] sm:min-h-[36px] inline-flex items-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] dark:hover:text-onmedia'
                    )}
                  >
                    Open Vibes
                  </button>
                )}
              </div>
              {activeVibesError && (
                <div
                  role="alert"
                  className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] px-3 py-2 text-xs text-[var(--arv-warning)] dark:border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] dark:bg-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] dark:text-[var(--arv-warning)]"
                >
                  <span>{activeVibesError}</span>
                  <button
                    type="button"
                    onClick={() => setActiveVibesNonce((n) => n + 1)}
                    className="min-h-[36px] shrink-0 rounded-lg px-2 font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className="flex items-center gap-3 overflow-x-auto no-scrollbar pb-1">
                {ownActiveVibe && (
                  <div className="w-16 shrink-0 flex flex-col items-center text-center py-0.5">
                    <button
                      type="button"
                      onClick={() => navigate('/vibes', { state: { vibeUserId: user.uid } })}
                      aria-label="View your active Vibe"
                      className="mb-1 block rounded-full group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <div
                        className={cn(
                          'w-12 h-12 rounded-full p-[2px]',
                          !ownActiveVibe.hasUnseen && 'bg-arv-surface-inset'
                        )}
                        style={ownActiveVibe.hasUnseen ? { background: BRAND_GRADIENT } : undefined}
                      >
                        <LazyImage
                          src={getSafeAvatarUrl(user?.photoURL, user?.displayName, user?.uid)}
                          alt="Your Vibe"
                          className="w-full h-full rounded-full object-cover border-2 border-[var(--arv-canvas)] transition-opacity"
                        />
                      </div>
                    </button>
                    <span className="text-[11px] font-medium truncate max-w-full">
                      Your Vibe
                    </span>
                  </div>
                )}

                {topStripPeers.map((peer) => (
                  <button
                    key={peer.userId}
                    type="button"
                    onClick={() => {
                      if (peer.hasVibe) {
                        navigate('/vibes', { state: { vibeUserId: peer.userId } });
                      } else if (peer.conversation) {
                        openConversationWithSeed(peer.conversation);
                      } else {
                        navigate(`/profile/${peer.userId}`);
                      }
                    }}
                    aria-label={
                      peer.hasVibe
                        ? `View ${peer.name}'s Vibe`
                        : peer.conversation
                          ? `Message ${peer.name}${peer.isOnline ? ' (Online)' : ''}`
                          : `Open ${peer.name}'s profile`
                    }
                    className="w-16 shrink-0 flex flex-col items-center text-center group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl py-0.5"
                  >
                    <div className="relative mb-1 transition-transform group-hover:scale-105">
                      <div
                        className={cn(
                          'w-12 h-12 rounded-full p-[2px]',
                          peer.hasVibe && !peer.hasUnseenVibe && ('bg-arv-surface-inset'),
                          !peer.hasVibe && (peer.isOnline ? 'bg-[color-mix(in_srgb,var(--arv-success)_40%,transparent)]' : 'bg-transparent')
                        )}
                        style={peer.hasUnseenVibe ? { background: BRAND_GRADIENT } : undefined}
                      >
                        <LazyImage
                          src={peer.avatar}
                          alt={peer.name}
                          className={cn(
                            'w-full h-full rounded-full object-cover border-2',
                            'border-[var(--arv-canvas)]'
                          )}
                        />
                      </div>
                      {peer.isOnline && (
                        <span
                          aria-label="Online"
                          className={cn(
                            'absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full bg-[var(--arv-success)] border-2 shadow-sm',
                            'border-[var(--arv-canvas)]'
                          )}
                        />
                      )}
                    </div>
                    <span className="text-[11px] font-medium truncate max-w-full">{peer.name}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* True Pinned Strip */}
          {pinnedItems.length > 0 && (
            <section aria-label="Pinned conversations">
              <div className="flex items-center justify-between mb-2 px-1">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary">
                  <Pin className="w-3.5 h-3.5 rotate-45 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                  <span>Pinned</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{pinnedItems.length}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPinnedOnly((v) => !v)}
                  className={cn(
                    'text-xs font-medium transition-colors rounded-xl px-2.5 py-2 min-h-[44px] inline-flex items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    pinnedOnly
                      ? 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] font-semibold'
                      : 'text-arv-ink-muted hover:text-arv-ink'
                  )}
                >
                  {pinnedOnly ? 'Show all' : 'Filter pinned'}
                </button>
              </div>

              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                {pinnedItems.map((item) => {
                  const isCurrent = activeConversationId === item.id;
                  const hasActiveVibe = Boolean(item.peerId && vibeAuthorIds.has(item.peerId));
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openConversationWithSeed(item)}
                      className={cn(
                        'w-20 shrink-0 p-2 rounded-xl border transition-colors flex flex-col items-center text-center relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        isCurrent
                          ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                          : 'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]'
                      )}
                    >
                      <div
                        className={cn('relative mb-1.5 rounded-full', hasActiveVibe && 'p-[2px]')}
                        style={hasActiveVibe ? { background: BRAND_GRADIENT } : undefined}
                      >
                        <LazyImage
                          src={item.avatar}
                          alt={item.name}
                          className={cn(
                            'w-10 h-10 rounded-full object-cover',
                            hasActiveVibe && ('border-2 border-[var(--arv-canvas)]')
                          )}
                        />
                        {item.unread > 0 && (
                          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-arvdoul-gradient text-onmedia text-[10px] font-bold flex items-center justify-center tabular-nums">
                            {item.unread}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-0.5 max-w-full">
                        <p className="text-[11px] font-semibold truncate">{item.name}</p>
                        {item.verified && (
                          <CheckCircle2 className="w-3 h-3 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Missed Calls Indicator Banner */}
          {activeFilter !== 'calls' && unseenMissedCallsCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveFilter('calls')}
              className={cn(
                'w-full p-2.5 rounded-2xl border flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--arv-error)_50%,transparent)]'
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] flex items-center justify-center shrink-0">
                  <PhoneMissed className="w-4 h-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate text-[var(--arv-error)] dark:text-[var(--arv-error)]">
                    {unseenMissedCallsCount} missed call{unseenMissedCallsCount === 1 ? '' : 's'}
                  </p>
                  <p className={cn('text-[11px] truncate', 'text-arv-ink-secondary')}>
                    Tap to review and call back
                  </p>
                </div>
              </div>
              <span className="text-xs font-semibold text-[var(--arv-error)] dark:text-[var(--arv-error)] shrink-0">
                View Calls
              </span>
            </button>
          )}

          {/* Pending Message Requests */}
          {activeFilter !== 'requests' && messageRequests.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveFilter('requests')}
              className={cn(
                'w-full p-2.5 rounded-xl border flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-arv-surface-inset border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
              )}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <UserPlus className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold truncate">
                    {messageRequests.length} pending message request{messageRequests.length === 1 ? '' : 's'}
                  </p>
                  <p className={cn('text-[11px] truncate', 'text-arv-ink-muted')}>
                    Review senders before adding them to your inbox
                  </p>
                </div>
              </div>
              <span className="text-xs font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] shrink-0">
                Open
              </span>
            </button>
          )}

          {activeFilter === 'requests' && (
            <section aria-label="Message requests" className="space-y-2">
              <h2
                className={cn(
                  'text-xs font-semibold px-1 tabular-nums',
                  'text-arv-ink-muted'
                )}
              >
                Message requests ({requestsError ? '—' : messageRequests.length})
              </h2>
              {requestsError ? (
                <div className={cn('text-center py-10 px-4 text-sm', 'text-[var(--arv-warning)] dark:text-[var(--arv-warning)]')} role="alert">
                  <p>{requestsError}</p>
                  <button
                    type="button"
                    onClick={() => setRequestsNonce((n) => n + 1)}
                    className="mt-3 min-h-[44px] rounded-xl border border-arv-line bg-arv-surface-inset px-4 text-xs font-semibold text-arv-ink"
                  >
                    Retry
                  </button>
                </div>
              ) : messageRequests.length === 0 ? (
                <div className={cn('text-center py-12 px-4 text-sm', 'text-arv-ink-muted')}>
                  <UserPlus className="w-8 h-8 mx-auto mb-2.5 opacity-40" aria-hidden="true" />
                  <p>No pending message requests.</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {messageRequests.map((req) => (
                    <div
                      key={req.id}
                      className={cn(
                        'p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3',
                        'bg-arv-surface-raised border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => req.senderId && navigate(`/profile/${req.senderId}`)}
                        className="flex items-center gap-2.5 min-w-0 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        {req.senderAvatar ? (
                          <LazyImage
                            src={req.senderAvatar}
                            alt=""
                            className="w-9 h-9 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-full bg-arvdoul-gradient flex items-center justify-center text-xs font-bold text-onmedia shrink-0">
                            {pickDisplayName([req.senderName], {
                              fallback: req.senderId ? String(req.senderId).slice(0, 2).toUpperCase() : '—',
                            })
                              .charAt(0)
                              .toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-semibold truncate">
                            {pickDisplayName([req.senderName], {
                              fallback: req.senderId ? `user ${String(req.senderId).slice(0, 6)}` : '—',
                            })}
                          </p>
                          <p className={cn('text-[11px]', 'text-arv-ink-muted')}>
                            Wants to message you · Tap to view profile
                          </p>
                        </div>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleRequestResponse(req.id, true)}
                          className="min-h-[44px] px-3.5 rounded-xl text-onmedia text-xs font-bold hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRequestResponse(req.id, false)}
                          className={cn(
                            'min-h-[44px] px-3.5 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            'bg-arv-surface-inset text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          Decline
                        </button>
                        {req.senderId && (
                          <button
                            type="button"
                            onClick={() => handleBlockRequester(req)}
                            aria-label="Block requester"
                            title="Block user"
                            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <Ban className="w-4 h-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Call History Tab */}
          {activeFilter === 'calls' && (
            <section aria-label="Call history" className="space-y-2">
              <h2 className={cn('text-xs font-semibold px-1', 'text-arv-ink-muted')}>
                Recent calls ({callHistory.length})
              </h2>
              {loadingCalls && callHistory.length === 0 ? (
                <ConversationsSkeleton isDark={isDark} count={5} />
              ) : callsError && callHistory.length === 0 ? (
                <ErrorState title="Could not load call history" message={callsError} onRetry={() => setCallsNonce((n) => n + 1)} />
              ) : callHistory.length === 0 ? (
                <div className={cn('text-center py-12 px-4 text-sm', 'text-arv-ink-muted')}>
                  <Phone className="w-8 h-8 mx-auto mb-2.5 opacity-40" aria-hidden="true" />
                  <p>No recent voice or video calls.</p>
                </div>
              ) : (
                callHistory.map((call) => {
                  const isOutgoing = call.callerId === user?.uid;
                  const isMissed = ['missed', 'timed_out', 'rejected'].includes(call.status);
                  const peerIds = [call.callerId, ...(call.calleeIds || [])].filter((id) => id && id !== user?.uid);
                  const primaryPeerId = peerIds[0] || null;
                  const peerProf = primaryPeerId ? callsProfileMap[primaryPeerId] : null;
                  const peerName = pickDisplayName(
                    [peerProf?.displayName, peerProf?.username, !isOutgoing ? call.callerName : null],
                    { fallback: call.isGroup ? 'Group call' : primaryPeerId ? `user ${String(primaryPeerId).slice(0, 6)}` : 'Call' }
                  );
                  const peerAvatar = getSafeAvatarUrl(peerProf?.photoURL || (!isOutgoing ? call.callerPhoto : null), peerName, primaryPeerId || call.id);
                  const matchingConv = call.conversationId
                    ? { id: call.conversationId }
                    : conversations.find((c) => c.peerId === primaryPeerId);
                  const redialTarget = matchingConv?.id;
                  const created = call.createdAt ? new Date(call.createdAt) : null;
                  const durLabel = call.durationSeconds > 0
                    ? `${Math.floor(call.durationSeconds / 60)}:${String(call.durationSeconds % 60).padStart(2, '0')}`
                    : (call.status || 'ended');

                  return (
                    <div
                      key={call.id}
                      className={cn(
                        'p-3 rounded-2xl border flex items-center justify-between gap-3',
                        'bg-arv-surface-raised border-arv-line'
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!primaryPeerId) return;
                            if (vibeAuthorIds.has(primaryPeerId)) {
                              navigate('/vibes', { state: { vibeUserId: primaryPeerId } });
                            } else {
                              navigate(`/profile/${primaryPeerId}`);
                            }
                          }}
                          aria-label={
                            primaryPeerId && vibeAuthorIds.has(primaryPeerId)
                              ? `View ${peerName}'s Vibe`
                              : `Open ${peerName}'s profile`
                          }
                          className={cn(
                            'relative shrink-0 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            primaryPeerId && vibeAuthorIds.has(primaryPeerId) && 'p-[2px]'
                          )}
                          style={primaryPeerId && vibeAuthorIds.has(primaryPeerId) ? { background: BRAND_GRADIENT } : undefined}
                        >
                          <LazyImage src={peerAvatar} alt={peerName} className="w-10 h-10 rounded-full object-cover shrink-0" />
                        </button>
                        <div className="min-w-0 flex-1">
                          <p className={cn('text-sm font-semibold truncate', isMissed && !isOutgoing ? 'text-[var(--arv-error)]' : '')}>
                            {peerName}
                          </p>
                          <div className={cn('flex items-center gap-1.5 text-[11px] mt-0.5', 'text-arv-ink-muted')}>
                            {isMissed ? (
                              <PhoneMissed className="w-3 h-3 text-[var(--arv-error)] shrink-0" aria-hidden="true" />
                            ) : isOutgoing ? (
                              <PhoneOutgoing className="w-3 h-3 text-[var(--arv-success)] shrink-0" aria-hidden="true" />
                            ) : (
                              <PhoneIncoming className="w-3 h-3 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                            )}
                            <span>
                              {isMissed
                                ? `Missed ${call.callType === 'video' ? 'video' : 'voice'}`
                                : isOutgoing
                                  ? `Outgoing ${call.callType === 'video' ? 'video' : 'voice'}`
                                  : `Incoming ${call.callType === 'video' ? 'video' : 'voice'}`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{durLabel}</span>
                            {created && !Number.isNaN(created.getTime()) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{created.toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {redialTarget && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => navigate(`/call/${redialTarget}?type=audio`)}
                            aria-label={`Voice call ${peerName}`}
                            className={cn('min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors', 'hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]')}
                          >
                            <Phone className="w-4 h-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => navigate(`/call/${redialTarget}?type=video`)}
                            aria-label={`Video call ${peerName}`}
                            className={cn('min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors', 'hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]')}
                          >
                            <Video className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          )}

          {/* Conversation List */}
          {activeFilter !== 'requests' && activeFilter !== 'calls' && (
          <section aria-label="Conversations" className="space-y-1.5">
            {loadingConversations && filteredConversations.length === 0 && (
              <ConversationsSkeleton isDark={isDark} count={7} />
            )}

            {!loadingConversations && streamStatus !== 'live' && !conversationsError && filteredConversations.length > 0 && (
              <div
                role="status"
                className={cn(
                  'mb-2 px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs',
                  'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
                )}
              >
                <span>
                  {streamStatus === 'reconnecting'
                    ? 'Reconnecting live inbox updates...'
                    : 'Live inbox updates paused. Showing latest cached conversations.'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setStreamStatus('reconnecting');
                    setConversationsNonce((n) => n + 1);
                  }}
                  className={cn(
                    'shrink-0 min-h-[44px] px-3.5 py-2 rounded-xl font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    'bg-arv-surface-raised hover:bg-[var(--arv-surface-hover)] text-arv-ink border border-arv-line'
                  )}
                >
                  Retry
                </button>
              </div>
            )}

            {!loadingConversations && conversationsError && (
              <ErrorState
                title="Could not load your conversations"
                message={conversationsError}
                onRetry={() => setConversationsNonce((n) => n + 1)}
              />
            )}

            {!loadingConversations && inboxResolved && !conversationsError && filteredConversations.length === 0 && (
              <div className={cn('text-center py-12 px-4 text-sm space-y-3', 'text-arv-ink-muted')}>
                <MessageSquare className="w-8 h-8 mx-auto opacity-40" aria-hidden="true" />
                <p>
                  {conversations.length === 0
                    ? 'No conversations yet — start a new chat anytime.'
                    : searchQuery.trim()
                      ? `No conversations match “${searchQuery.trim()}”.`
                      : 'No conversations in this view.'}
                </p>
                {conversations.length === 0 && (
                  <button
                    type="button"
                    onClick={() => navigate('/messages/new')}
                    style={{ background: BRAND_GRADIENT }}
                    className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-2xl text-onmedia text-xs font-bold shadow-sm hover:brightness-105 active:scale-[0.98] transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>New Conversation</span>
                  </button>
                )}
                {conversations.length > 0 && (searchQuery.trim() || pinnedOnly || activeFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setPinnedOnly(false);
                      setActiveFilter('all');
                    }}
                    className={cn(
                      'min-h-[40px] px-4 rounded-xl text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line bg-arv-surface-raised text-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-hover)] dark:text-[var(--arv-brand-soft-violet)]'
                    )}
                  >
                    Show all conversations
                  </button>
                )}
              </div>
            )}

            {filteredConversations.map((item, rowIdx) => {
              if (item.isAd) {
                const adThumb = item.avatar
                  ? getSafeAvatarUrl(item.avatar, item.name, item.id)
                  : null;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'p-3 rounded-2xl border flex items-center gap-3 transition-colors',
                      'bg-arv-surface-raised border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenInboxAd(item)}
                      className="flex items-center gap-3 min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
                    >
                      {adThumb ? (
                        <LazyImage
                          src={adThumb}
                          alt={item.name}
                          className="w-11 h-11 rounded-xl object-cover shrink-0 border border-white/10"
                        />
                      ) : (
                        <div
                          className="w-11 h-11 rounded-xl flex items-center justify-center text-onmedia text-xs font-bold shrink-0"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          Ad
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold text-sm truncate">{item.name}</h3>
                          <span className={cn('text-[10px] font-semibold uppercase tracking-wider shrink-0 px-1.5 py-0.5 rounded', 'bg-arv-surface-inset text-arv-ink-secondary')}>
                            Sponsored
                          </span>
                        </div>
                        {item.preview && (
                          <p className={cn('text-xs truncate mt-0.5', 'text-arv-ink-muted')}>
                            {item.preview}
                          </p>
                        )}
                      </div>
                      <span
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-onmedia shadow-sm"
                        style={{ background: BRAND_GRADIENT }}
                      >
                        <span>{item.ctaText || 'Learn more'}</span>
                        <ExternalLink className="w-3 h-3" aria-hidden="true" />
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDismissedAdIds((prev) => ({ ...prev, [item.id]: true }))}
                      aria-label={`Hide sponsored item ${item.name}`}
                      className={cn(
                        'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        'text-arv-ink-muted hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                      )}
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                );
              }

              const isCurrent = activeConversationId === item.id;
              const isKeyboardFocused = focusedIndex === rowIdx;
              const isMenuOpen = openMenuId === item.id;
              const hasActiveVibe = Boolean(item.peerId && vibeAuthorIds.has(item.peerId));

              return (
                <div
                  key={item.id}
                  className={cn(
                    'relative p-3 rounded-2xl border transition-all duration-150 flex items-center justify-between gap-2 group',
                    blurEnabled && 'backdrop-blur',
                    isCurrent || isKeyboardFocused
                      ? 'bg-arvdoul-purple/15 border-arvdoul-purple/50 shadow-sm'
                      : 'bg-arv-surface-raised border-arv-line hover:border-arvdoul-purple/40 hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  {isCurrent && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-3 bottom-3 w-1 rounded-r-full"
                      style={{ background: BRAND_GRADIENT }}
                    />
                  )}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (item.type === 'direct' && item.peerId) {
                          if (hasActiveVibe) {
                            navigate('/vibes', { state: { vibeUserId: item.peerId } });
                          } else {
                            navigate(`/profile/${item.peerId}`);
                          }
                        } else {
                          openConversationWithSeed(item);
                        }
                      }}
                      aria-label={
                        item.type === 'direct' && item.peerId
                          ? hasActiveVibe
                            ? `View ${item.name}'s Vibe`
                            : `Open ${item.name}'s profile`
                          : `Open ${item.name}`
                      }
                      className={cn(
                        'relative shrink-0 rounded-full cursor-pointer transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                        hasActiveVibe && 'p-[2px]'
                      )}
                      style={hasActiveVibe ? { background: BRAND_GRADIENT } : undefined}
                    >
                      <LazyImage
                        src={item.avatar}
                        alt={item.name}
                        className={cn(
                          'w-11 h-11 rounded-full object-cover',
                          hasActiveVibe && ('border-2 border-[var(--arv-canvas)]')
                        )}
                      />
                      {item.type === 'direct' && item.activeDot && (
                        <span
                          className={cn(
                            'absolute bottom-0 right-0 w-3 h-3 rounded-full bg-[var(--arv-success)] border-2',
                            'border-[var(--arv-canvas)]'
                          )}
                          aria-label="Online"
                        />
                      )}
                    </button>

                    <button
                      type="button"
                      onMouseEnter={() => prefetchRoute('/messages/chat')}
                      onTouchStart={() => prefetchRoute('/messages/chat')}
                      onClick={() => openConversationWithSeed(item)}
                      className="min-w-0 flex-1 text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 min-w-0">
                          <h3
                            className={cn(
                              'text-sm truncate',
                              item.unread > 0 ? 'font-bold' : 'font-semibold',
                              'text-arv-ink'
                            )}
                          >
                            {renderHighlightedText(item.name, searchQuery)}
                          </h3>
                          {item.verified && (
                            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                          )}
                          {item.peerLevel && (
                            <span
                              title={item.peerRank ? `Level ${item.peerLevel} · ${item.peerRank}` : `Level ${item.peerLevel}`}
                              className="text-[11px] font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] tabular-nums shrink-0"
                            >
                              · Lv.{item.peerLevel}
                            </span>
                          )}
                          {item.pinned && (
                            <Pin className="w-3 h-3 text-[var(--arv-brand-violet)] rotate-45 shrink-0" aria-label="Pinned" />
                          )}
                          {item.muted && (
                            <BellOff className="w-3 h-3 text-arv-ink-muted shrink-0" aria-label="Muted" />
                          )}
                        </div>

                        {item.time && (
                          <span
                            className={cn(
                              'text-[11px] font-medium tabular-nums shrink-0',
                              item.unread > 0
                                ? 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] font-semibold'
                                : 'text-arv-ink-muted'
                            )}
                          >
                            {item.time}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        {typingMap[item.id] ? (
                          <div className="flex items-center gap-1.5 text-xs min-w-0 flex-1 text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] font-semibold">
                            <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '0ms' }} />
                              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '180ms' }} />
                              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '360ms' }} />
                            </span>
                            <span className="truncate">typing...</span>
                          </div>
                        ) : draftMap[item.id]?.text && (!item.lastActivityMs || !draftMap[item.id]?.updatedAt || draftMap[item.id].updatedAt > item.lastActivityMs) ? (
                          <div className="flex items-center gap-1 text-xs min-w-0 flex-1">
                            <span className="font-semibold text-[var(--arv-warning)] shrink-0">Draft:</span>
                            <p className="truncate italic text-arv-ink-secondary">
                              {draftMap[item.id].text}
                            </p>
                          </div>
                        ) : (
                        <div
                          className={cn(
                            'flex items-center gap-1.5 text-xs min-w-0 flex-1',
                            item.unread > 0
                              ? 'text-arv-ink font-medium'
                              : 'text-arv-ink-muted'
                          )}
                        >
                          {item.isOwnLastMessage && (item.preview || item.attachmentType) && (
                            <span className="shrink-0" aria-label={item.lastMessageRead ? 'Read' : item.lastMessageDelivered ? 'Delivered' : 'Sent'}>
                              {item.lastMessageRead ? (
                                <CheckCheck className="w-3.5 h-3.5 text-[var(--arv-info)]" aria-hidden="true" />
                              ) : item.lastMessageDelivered ? (
                                <CheckCheck className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
                              ) : (
                                <Check className="w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
                              )}
                            </span>
                          )}
                          {item.attachmentType && (
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 shrink-0',
                                item.isMissedCall ? 'text-[var(--arv-error)] font-medium' : 'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
                              )}
                            >
                              {item.attachmentType === 'image' && <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'video' && <Video className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'audio' && <Music className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'voice' && <Mic className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'view_once' && <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'link' && <Link2 className="w-3.5 h-3.5" aria-hidden="true" />}
                              {item.attachmentType === 'call' && (
                                item.isMissedCall
                                  ? <PhoneMissed className="w-3.5 h-3.5 text-[var(--arv-error)]" aria-hidden="true" />
                                  : <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              {(item.attachmentType === 'vibe' ||
                                item.attachmentType === 'vibe_reply' ||
                                item.attachmentType === 'vibe_share') && (
                                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              {(item.attachmentType === 'file' ||
                                item.attachmentType === 'gif' ||
                                item.attachmentType === 'location' ||
                                item.attachmentType === 'contact' ||
                                item.attachmentType === 'poll' ||
                                item.attachmentType === 'shared_content') && (
                                <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                              <span>
                                {item.isMissedCall ? 'Missed call' : (ATTACHMENT_LABEL[item.attachmentType] || item.attachmentType)}
                              </span>
                              {item.preview && !item.isMissedCall && <span aria-hidden="true">·</span>}
                            </span>
                          )}
                          <p className="truncate">
                            {item.preview
                              ? renderHighlightedText(item.isMissedCall && /missed/i.test(item.preview) ? '' : item.preview, searchQuery)
                              : (item.attachmentType ? '' : 'No messages yet')}
                          </p>
                        </div>
                        )}

                        {item.unread > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-arvdoul-gradient text-onmedia text-[11px] font-bold flex items-center justify-center tabular-nums shrink-0">
                            {item.unread}
                          </span>
                        )}
                      </div>
                    </button>
                  </div>

                  {/* Row Actions Menu Trigger (Sibling, Never Nested) */}
                  <button
                    type="button"
                    aria-label={`Options for ${item.name}`}
                    aria-expanded={isMenuOpen}
                    onClick={() => setOpenMenuId(isMenuOpen ? null : item.id)}
                    className={cn(
                      'min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'text-arv-ink-muted hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                    )}
                  >
                    <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                  </button>

                  {isMenuOpen && (
                    <>
                      <button
                        type="button"
                        aria-label="Close options menu"
                        onClick={() => setOpenMenuId(null)}
                        className="fixed inset-0 z-30 cursor-default"
                      />
                      <div
                        role="menu"
                        className={cn(
                          'absolute right-2 z-40 w-44 rounded-xl border p-1 shadow-xl',
                          rowIdx >= filteredConversations.length - 2 && filteredConversations.length > 2
                            ? 'bottom-12'
                            : 'top-12',
                          'bg-arv-surface-raised border-arv-line text-arv-ink'
                        )}
                      >
                        {item.unread > 0 ? (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => handleMarkSingleRead(item.id)}
                            className={cn(
                              'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                              'hover:bg-[var(--arv-surface-hover)]'
                            )}
                          >
                            <CheckCheck className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                            <span>Mark as read</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => handleMarkSingleUnread(item.id)}
                            className={cn(
                              'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                              'hover:bg-[var(--arv-surface-hover)]'
                            )}
                          >
                            <Mail className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                            <span>Mark as unread</span>
                          </button>
                        )}

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleTogglePin(item.id, item.pinned)}
                          className={cn(
                            'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                            'hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{item.pinned ? 'Unpin' : 'Pin'}</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleToggleMute(item.id, item.muted)}
                          className={cn(
                            'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                            'hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          {item.muted ? (
                            <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{item.muted ? 'Unmute' : 'Mute'}</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() =>
                            handleToggleArchive(item.id, item.category === 'archived', item.type)
                          }
                          className={cn(
                            'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                            'hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          {item.category === 'archived' ? (
                            <ArchiveRestore className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{item.category === 'archived' ? 'Unarchive' : 'Archive'}</span>
                        </button>

                        {item.type === 'direct' && item.peerId && (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/call/${item.id}?type=audio`);
                              }}
                              className={cn(
                                'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                                'hover:bg-[var(--arv-surface-hover)]'
                              )}
                            >
                              <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Voice call</span>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/call/${item.id}?type=video`);
                              }}
                              className={cn(
                                'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                                'hover:bg-[var(--arv-surface-hover)]'
                              )}
                            >
                              <Video className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Video call</span>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/profile/${item.peerId}`);
                              }}
                              className={cn(
                                'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                                'hover:bg-[var(--arv-surface-hover)]'
                              )}
                            >
                              <User className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>View profile</span>
                            </button>

                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/gift/${item.peerId}`);
                              }}
                              className={cn(
                                'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]',
                                'hover:bg-[var(--arv-surface-hover)]'
                              )}
                            >
                              <Gift className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Send gift</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuId(null);
                            navigate(`/messages/${item.id}/settings`);
                          }}
                          className={cn(
                            'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors',
                            'hover:bg-[var(--arv-surface-hover)]'
                          )}
                        >
                          <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Settings</span>
                        </button>

                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleRequestDeleteConversation(item)}
                          className={cn(
                            'w-full min-h-[44px] text-left px-3 py-2.5 rounded-xl text-xs font-medium flex items-center gap-2 transition-colors text-[var(--arv-error)]',
                            'hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)]'
                          )}
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Delete chat</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}

            {hasMore && !loadingConversations && (
              <div ref={loadMoreSentinelRef} className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className={cn(
                    'min-h-[44px] px-5 rounded-2xl text-xs font-semibold border transition-colors flex items-center gap-2 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    'bg-arv-surface-inset border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>{loadingMore ? 'Loading more…' : 'Load more conversations'}</span>
                </button>
              </div>
            )}

            {/* Global Cross-Conversation Message Search Matches */}
            {searchQuery.trim().length >= 2 && (
              <div className="pt-3 space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-xs font-semibold text-arv-ink-muted">
                    Messages matching “{searchQuery.trim()}”
                  </h3>
                  {searchingGlobal && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--arv-brand-violet)]" aria-hidden="true" />}
                </div>
                {!searchingGlobal && globalSearchError ? (
                  <p role="alert" className="px-1 text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                    {globalSearchError}
                  </p>
                ) : !searchingGlobal && globalResults.length === 0 ? (
                  <p className="px-1 text-xs text-arv-ink-muted">
                    No matching message text found in recent chats.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {globalResults.map((hit) => (
                      <button
                        key={`${hit.conversationId}_${hit.messageId}`}
                        type="button"
                        onClick={() => navigate(`/messages/${hit.conversationId}?highlight=${encodeURIComponent(hit.messageId)}`)}
                        className={cn(
                          'w-full min-h-[56px] p-2.5 rounded-2xl border flex items-center gap-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                          'bg-arv-surface-raised border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]'
                        )}
                      >
                        <LazyImage src={hit.conversationAvatar} alt={hit.conversationName} className="w-9 h-9 rounded-full object-cover shrink-0" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold truncate">{hit.conversationName}</p>
                          <p className={cn('text-xs truncate', 'text-arv-ink-muted')}>
                            {renderHighlightedText(hit.content, searchQuery)}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
          )}
        </div>
      </div>

      {/* Desktop Right-Pane Empty Workspace (on /messages index only) */}
      {!sidebarMode && (
        <div
          className={cn(
            'hidden lg:flex flex-1 min-w-0 flex-col items-center justify-center p-10 text-center',
            'bg-arv-canvas'
          )}
        >
          <div className={cn(
            'max-w-md w-full rounded-3xl border p-8 space-y-5',
            blurEnabled && 'backdrop-blur',
            'bg-arv-surface-raised border-arv-line shadow-sm',
            blurEnabled && 'backdrop-blur'
          )}>
            <div
              className="w-16 h-16 mx-auto rounded-2xl flex items-center justify-center text-onmedia shadow-lg"
              style={{ background: BRAND_GRADIENT }}
            >
              <MessageSquare className="w-8 h-8" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-xl font-bold tracking-tight">Select a conversation</h2>
              <p className={cn('text-sm leading-relaxed', 'text-arv-ink-muted')}>
                Choose a chat from your inbox, press Ctrl/Cmd+K to search, or jump back in below.
              </p>
            </div>
            {quickDesktopContacts.length > 0 && (
              <div className="grid grid-cols-3 gap-2 pt-1">
                {quickDesktopContacts.map((contact) => (
                  <button
                    key={contact.id}
                    type="button"
                    onClick={() => openConversationWithSeed(contact)}
                    className={cn(
                      'min-h-[44px] p-2.5 rounded-2xl border flex flex-col items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)]'
                    )}
                  >
                    <LazyImage src={contact.avatar} alt={contact.name} className="w-10 h-10 rounded-full object-cover" />
                    <span className="text-[11px] font-semibold truncate max-w-full">{contact.name}</span>
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => navigate('/messages/new')}
              className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-2xl text-onmedia text-sm font-bold shadow-sm hover:brightness-105 active:scale-[0.98] transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>New Conversation</span>
            </button>
          </div>
        </div>
      )}

      {deleteConvTarget && (
        <div
          className={cn(
            'fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4',
            'arv-media-overlay'
          )}
          ref={deleteConvDialog.dialogRef}
          onKeyDown={deleteConvDialog.handleKeyDown}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Delete chat"
          onClick={() => !deletingConv && setDeleteConvTarget(null)}
        >
          <div
            className={cn(
              'arv-glass-f w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl p-5 space-y-4',
              'text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h2 className="text-base font-bold">Delete chat?</h2>
              <p className={cn('text-xs leading-relaxed', 'text-arv-ink-secondary')}>
                This clears your chat history with <span className="font-semibold">{deleteConvTarget.name || 'this contact'}</span> and removes the conversation from your inbox. Future messages will start fresh.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={deletingConv}
                onClick={() => setDeleteConvTarget(null)}
                className={cn(
                  'flex-1 min-h-[44px] rounded-2xl text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingConv}
                onClick={handleConfirmDeleteConversation}
                className="flex-1 min-h-[44px] rounded-2xl text-sm font-semibold bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia disabled:opacity-50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {deletingConv ? 'Deleting…' : 'Delete chat'}
              </button>
            </div>
          </div>
        </div>
      )}
      {!sidebarMode && hasTopAppBar && (
        <button
          type="button"
          onMouseEnter={() => prefetchRoute('/messages/new')}
          onTouchStart={() => prefetchRoute('/messages/new')}
          onClick={() => navigate('/messages/new')}
          aria-label="Start new conversation"
          style={{ background: BRAND_GRADIENT }}
          className="lg:hidden fixed bottom-24 right-4 z-30 min-w-[52px] min-h-[52px] px-4 rounded-2xl text-onmedia text-xs font-bold flex items-center justify-center gap-1.5 shadow-xl hover:brightness-105 active:scale-95 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        >
          <Plus className="w-5 h-5" aria-hidden="true" />
          <span>New</span>
        </button>
      )}
    </div>
  );
}
