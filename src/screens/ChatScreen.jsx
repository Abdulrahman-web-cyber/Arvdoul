import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/ChatScreen.jsx

/**
 * ARVDOUL CHAT SCREEN — REAL MESSAGING (no simulation)
 *
 * Previously this screen rendered hardcoded mock messages ("Hey! How are you
 * doing?", Unsplash media, a simulated "Isabella" auto-responder, a fake
 * voice-note player). This rebuild is wired end-to-end to the real
 * messagesService:
 *
 *  - conversation loaded by :conversationId (title, participants, type)
 *  - realtime subscription: new messages, typing indicators
 *  - 1:1 counterpart presence read from `user_presence/{uid}` (N458)
 *  - send text (plaintext by default; the e2ee flag has no key provisioning wired)
 *  - send images/videos/files and VOICE messages (MediaRecorder -> upload ->
 *    send; the recorder bug `ondata` -> `ondataavailable` is fixed)
 *  - reactions via reactToMessage (real, toggles)
 *  - read receipts (markMessageAsRead on view, Check/CheckCheck icons)
 *  - voice playback via real <audio>, duration metadata
 *  - loading / error / empty states; optimistic send with rollback
 */

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { getMessagingService, MESSAGING_CONFIG } from '../services/messagesService.js';
import {
  canPinGroupMessage,
  resolveSharedContentRoute,
  sanitizeExternalUrl,
  MESSAGE_DELIVERY_STATES,
  resolveGroupReceipts,
  toEpochMs,
  clearScopedDraft,
} from '../config/messagingContracts.js';
import MessageInput from '../components/messaging/MessageInput.jsx';
import MessageBubble from '../components/messaging/MessageBubble.jsx';
import { TopAppLoadingBanner } from '../components/Navigation/RouteProgressBar.jsx';
import { ChatSkeleton } from '../components/UI/Skeleton.jsx';
import { patchWarmConversationPreview, patchWarmConversationUnread, readWarmThread, writeWarmThread, removeWarmThread } from '../utils/localContentCache.js';
import { filterLiveMessages } from '../utils/messageExpiry.js';
import { copyToClipboard } from '../utils/shareUtils.js';
import { asArray } from '../utils/collectionShape.js';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { getLevelInfo, getRankTitle } from '../shared/levelConfig.cjs';
import {
  ArrowLeft,
  Users,
  Info,
  Search,
  Pin,
  Image as ImageIcon,
  ArrowDown,
  Bookmark,
  X,
  Reply,
  Phone,
  Video,
  Gift,
  EyeOff,
  CheckCircle2,
  User as UserIcon,
  FileText,
  Globe,
  Sparkles,
  Bell,
  BellOff,
  Archive,
  Ban,
  Clock,
  Trash2,
  CalendarClock,
  CheckSquare,
  Copy,
  Forward,
  UploadCloud,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Download,
  Timer,
  Send,
  CheckCheck,
  Check,
  UserPlus,
  Palette,
  ShieldCheck,
  Lock,
  Eye,
} from "lucide-react";
import { REPORT_REASONS } from '../utils/videoUtils';
import { pickDisplayName, resolveActorName } from '../services/profileReadModel.js';
import { format, isSameDay } from "date-fns";
import { LazyImage } from '../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import AddGroupMembersModal from '../components/messaging/AddGroupMembersModal.jsx';
import {
  CHAT_THEME_EVENT,
  getConversationThemeConfig,
  syncConversationThemeFromCloud,
} from '../utils/chatThemes.js';

function sanitizeChatError(err, fallback = 'Messages are syncing. Tap Retry to refresh.') {
  const code = String(err?.code || '').toLowerCase();
  const msg = typeof err === 'string' ? err : String(err?.message || '');
  const lower = msg.toLowerCase();
  if (lower.includes('client is offline') || lower.includes('failed to get document') || code === 'unavailable') {
    return 'You appear to be offline. Reconnect and tap Retry.';
  }
  if (code.includes('failed-precondition') || lower.includes('requires an index') || lower.includes('index')) {
    return fallback;
  }
  return msg || fallback;
}

function mergeAndSortMessages(prev, incoming, localToServerMap, viewerUid) {
  if (!incoming || incoming.isDeleted) return prev;
  if (viewerUid && Array.isArray(incoming.deletedFor) && incoming.deletedFor.includes(viewerUid)) {
    return prev.filter((m) => m.id !== incoming.id);
  }
  const idx = prev.findIndex(
    (m) => m.id === incoming.id || (localToServerMap && localToServerMap.get(m.id) === incoming.id)
  );
  let next;
  if (idx >= 0) {
    next = [...prev];
    next[idx] = {
      ...prev[idx],
      ...incoming,
      _local: false,
      _pending: false,
      _failed: false,
      _queued: false,
      _awaitingServerTimestamp: false,
    };
  } else {
    next = [...prev, incoming];
  }
  next.sort((a, b) => toEpochMs(a.createdAt) - toEpochMs(b.createdAt));
  return next;
}

function mapQueuedRecordToMessage(record, fallbackUid) {
  if (!record || !record.id) return null;
  const payload = record.data || {};
  const isSending = record.status === 'sending';
  const localClientId = record.options?.clientId || record.id;
  return {
    id: localClientId,
    clientId: localClientId,
    conversationId: record.conversationId,
    senderId: record.ownerUid || payload.senderId || fallbackUid,
    type: payload.type || 'text',
    content: payload.content || '',
    media: payload.media || (record.mediaFile ? { fileName: record.mediaFile.name || 'Attachment', isVoice: payload.type === 'voice' } : undefined),
    replyTo: payload.replyTo || null,
    createdAt: new Date(record.queuedAt || record.timestamp || record.options?.sentAt || Date.now()),
    _local: true,
    _queued: !isSending,
    _pending: isSending,
    _failed: false,
    _persisted: false,
    _awaitingServerTimestamp: true,
    deliveryState: isSending ? MESSAGE_DELIVERY_STATES.SENDING : MESSAGE_DELIVERY_STATES.QUEUED,
  };
}

export default function ChatScreen() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const { tier, blurEnabled } = useAdaptiveMaterial();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));

  const uid = user?.uid;
  const routeIntent = location.state || null;
  const seededConversation =
    routeIntent?.seedConversation && routeIntent.seedConversation.id === conversationId
      ? routeIntent.seedConversation
      : null;

  const uidSeed = uid || (() => {
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null) : null;
    } catch {
      return null;
    }
  })();
  const initialWarmThread = useMemo(
    () => (uidSeed && conversationId ? readWarmThread(uidSeed, conversationId) : null),
    [uidSeed, conversationId]
  );

  const [conversation, setConversation] = useState(
    () => initialWarmThread?.conversation ?? seededConversation ?? null
  );
  const [messages, setMessages] = useState(() => (
    Array.isArray(initialWarmThread?.messages) ? initialWarmThread.messages : []
  ));
  const [loading, setLoading] = useState(() => !initialWarmThread?.conversation && !seededConversation);
  const [loadError, setLoadError] = useState(null);
  const [streamState, setStreamState] = useState(() => (
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting'
  ));
  const [streamError, setStreamError] = useState(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const [typingUsers, setTypingUsers] = useState({});
  const [presence, setPresence] = useState(() => (
    seededConversation?.presenceOnline !== undefined
      ? {
          isOnline: Boolean(seededConversation.presenceOnline),
          lastActive: seededConversation.presenceLastActive || null,
        }
      : null
  ));
  const [presenceResolved, setPresenceResolved] = useState(false);
  const [peerMeta, setPeerMeta] = useState(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newSinceScroll, setNewSinceScroll] = useState(0);
  const [showInfoPanel, setShowInfoPanel] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [searchMeta, setSearchMeta] = useState(null);
  const [searching, setSearching] = useState(false);
  const [showInlineSearch, setShowInlineSearch] = useState(false);
  const [inlineSearchQuery, setInlineSearchQuery] = useState('');
  const [inlineSearchIndex, setInlineSearchIndex] = useState(0);
  const [isTabVisible, setIsTabVisible] = useState(() => (
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  ));
  const inlineSearchInputRef = useRef(null);
  const [pinnedMessages, setPinnedMessages] = useState([]);
  const [pinnedBannerIndex, setPinnedBannerIndex] = useState(0);
  const [sharedMedia, setSharedMedia] = useState([]);
  const [sharedFiles, setSharedFiles] = useState([]);
  const [sharedLinks, setSharedLinks] = useState([]);
  const [sharedContentItems, setSharedContentItems] = useState([]);
  const [loadingSharedTab, setLoadingSharedTab] = useState(false);
  const [infoTab, setInfoTab] = useState('pinned'); // pinned | media | files | links | shared | saved | search
  const [infoPanelError, setInfoPanelError] = useState(null);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [savedIds, setSavedIds] = useState({});
  const [savedMessages, setSavedMessages] = useState([]);
  const [openedViewOnceIds, setOpenedViewOnceIds] = useState({});
  const [activeViewOnce, setActiveViewOnce] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const handleDeleteRequest = useCallback((msg) => setDeleteTarget(msg), []);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const [historyModal, setHistoryModal] = useState(null); // { message, entries, loading, error }
  const [requestNotice, setRequestNotice] = useState(null);
  const [forwardTarget, setForwardTarget] = useState(null);
  const [forwardConversations, setForwardConversations] = useState([]);
  const [forwarding, setForwarding] = useState(false);
  const [pinnedIds, setPinnedIds] = useState([]);
  const [reportTarget, setReportTarget] = useState(null);
  const [reportReason, setReportReason] = useState('');
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);
  const [scheduledMessages, setScheduledMessages] = useState([]);
  const [showScheduledModal, setShowScheduledModal] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState({});
  const [infoTarget, setInfoTarget] = useState(null);
  const [convActionModal, setConvActionModal] = useState(null); // 'clear' | 'delete' | null
  const [runningConvAction, setRunningConvAction] = useState(false);

  // Each overlay owns its own focus trap; the hook keeps only the topmost
  // sheet handling Escape/Tab when two of them stack.
  const infoPanelDialog = useDialogA11y({ open: showInfoPanel, onClose: () => setShowInfoPanel(false) });
  const reportDialog = useDialogA11y({ open: Boolean(reportTarget), onClose: () => setReportTarget(null) });
  const deleteDialog = useDialogA11y({
    open: Boolean(deleteTarget),
    onClose: () => { if (!deletingMessage) setDeleteTarget(null); },
  });
  const historyDialog = useDialogA11y({ open: Boolean(historyModal), onClose: () => setHistoryModal(null) });
  const viewOnceDialog = useDialogA11y({ open: Boolean(activeViewOnce), onClose: () => setActiveViewOnce(null) });
  const forwardDialog = useDialogA11y({
    open: Boolean(forwardTarget),
    onClose: () => { if (!forwarding) setForwardTarget(null); },
  });
  const scheduledDialog = useDialogA11y({ open: showScheduledModal, onClose: () => setShowScheduledModal(false) });
  const infoDialog = useDialogA11y({ open: Boolean(infoTarget), onClose: () => setInfoTarget(null) });
  const convActionDialog = useDialogA11y({
    open: Boolean(convActionModal),
    onClose: () => { if (!runningConvAction) setConvActionModal(null); },
  });
  const [exportingChat, setExportingChat] = useState(false);
  const [showAddMembersModal, setShowAddMembersModal] = useState(false);
  const [themeConfig, setThemeConfig] = useState(() => getConversationThemeConfig(uidSeed, conversationId));
  const [lightboxMediaId, setLightboxMediaId] = useState(null);
  // Stable handlers: an inline arrow here would change identity every render and
  // defeat React.memo(MessageBubble), re-rendering the whole thread on each
  // parent update (typing/receipt/new-message state).
  const handleReportRequest = useCallback((msg) => {
    setReportTarget(msg);
    setReportReason('');
    setReportDetails('');
  }, []);
  const handleMessageInfoRequest = useCallback((msg) => setInfoTarget(msg), []);
  const handleOpenMediaLightboxRequest = useCallback((msg) => setLightboxMediaId(msg.id), []);
  const [droppedFiles, setDroppedFiles] = useState(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const highlightConsumedRef = useRef(null);
  const chatContainerRef = useRef(null);
  const mainRef = useRef(null);

  useEffect(() => {
    const effectiveOwner = uid || uidSeed;
    setThemeConfig(getConversationThemeConfig(effectiveOwner, conversationId));
    if (!uid || !conversationId) return undefined;
    let cancelled = false;
    syncConversationThemeFromCloud(uid, conversationId).then((synced) => {
      if (!cancelled && synced) setThemeConfig(synced);
    });
    return () => {
      cancelled = true;
    };
  }, [uid, uidSeed, conversationId]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const effectiveOwner = uid || uidSeed || 'anon';
    const onThemeChange = (e) => {
      if (e?.detail?.conversationId === conversationId) {
        setThemeConfig(getConversationThemeConfig(effectiveOwner, conversationId));
      }
    };
    const themeKey = `arvdoul:chat_theme:${effectiveOwner}:${conversationId}`;
    const wallpaperKey = `arvdoul:chat_wallpaper:${effectiveOwner}:${conversationId}`;
    const onStorage = (e) => {
      if (e.key !== themeKey && e.key !== wallpaperKey) return;
      setThemeConfig(getConversationThemeConfig(effectiveOwner, conversationId));
    };
    window.addEventListener(CHAT_THEME_EVENT, onThemeChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHAT_THEME_EVENT, onThemeChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [conversationId, uid, uidSeed]);

  const activeChatTheme = themeConfig.preset;
  const customWallpaper = themeConfig.hasCustomWallpaper ? themeConfig.customWallpaper : null;
  const themeSurfaceImage = isDark ? activeChatTheme.darkSurface : activeChatTheme.lightSurface;
  const hasActiveBackdrop = Boolean(customWallpaper?.imageUrl || themeSurfaceImage);

  const messagesEndRef = useRef(null);
  const pendingRef = useRef(new Map()); // localId -> {convId, data}
  const localToServerRef = useRef(new Map()); // localId -> server messageId
  const recentlySentRef = useRef(new Map()); // messageId -> { message, atMs }
  const messagesRef = useRef([]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const uploadTaskRef = useRef(null);
  const activeUploadLocalIdRef = useRef(null);
  const initialScrollDoneRef = useRef(false);
  const loadOlderRef = useRef(null);

  const conversationRef = useRef(conversation);
  useEffect(() => { conversationRef.current = conversation; }, [conversation]);

  // Debounced warm thread persistence (+ flush on unmount/conversation switch)
  useEffect(() => {
    if (!uid || !conversationId || !conversation || loadError) return undefined;
    const timer = setTimeout(() => {
      writeWarmThread(uid, conversationId, { conversation, messages });
    }, 400);
    return () => {
      clearTimeout(timer);
      writeWarmThread(uid, conversationId, { conversation, messages });
    };
  }, [uid, conversationId, conversation, messages, loadError]);

  // Conversation load + realtime subscription
  const loadMessages = useCallback(async (resolvedConv = null, options = {}) => {
    if (!conversationId || !uid) return { success: false, error: 'Conversation unavailable' };
    try {
      const svc = getMessagingService();
      const res = await svc.getMessages(conversationId, {
        cacheFirst: options.cacheFirst !== false,
        skipShardCounters: true,
        limit: 60,
        ...(resolvedConv ? { conversation: resolvedConv } : {}),
        deferReactions: true,
        onReactionsLoaded: (reactionsMap) => {
          if (!reactionsMap || typeof reactionsMap.get !== 'function' || reactionsMap.size === 0) return;
          setMessages((prev) =>
            prev.map((m) => {
              const r = reactionsMap.get(m.id);
              return r ? { ...m, reactions: r } : m;
            })
          );
        },
      });
      if (res?.success) {
        setHasMoreOlder(Boolean(res.hasMore));
        const serverMessages = res.messages || [];
        const serverIds = new Set(serverMessages.map((m) => m.id));
        const nowMs = Date.now();
        for (const [recentId, entry] of recentlySentRef.current.entries()) {
          if (serverIds.has(recentId) || !entry || (nowMs - entry.atMs) > 60000) {
            recentlySentRef.current.delete(recentId);
          }
        }
        const pending = Array.from(pendingRef.current.entries())
          .filter(([localId]) => !serverIds.has(localId))
          .filter(([localId]) => !serverIds.has(localToServerRef.current.get(localId)))
          .map(([localId, p]) => ({
            id: localId,
            _local: true,
            _pending: true,
            _awaitingServerTimestamp: true,
            deliveryState: MESSAGE_DELIVERY_STATES.SENDING,
            senderId: uid,
            type: p.data.type || 'text',
            content: p.data.content,
            media: p.data.media,
            createdAt: p.createdAt || new Date(),
          }));
        const pendingIds = new Set(pending.map((p) => p.id));
        const recent = Array.from(recentlySentRef.current.values())
          .map((entry) => entry.message)
          .filter((m) => m?.id && !serverIds.has(m.id) && !pendingIds.has(m.id));
        const queuedRecords = await (svc.offlineQueue?.getQueuedForConversation?.(conversationId, uid) || Promise.resolve([])).catch(() => []);
        const queued = (Array.isArray(queuedRecords) ? queuedRecords : [])
          .filter((rec) => {
            const cid = rec?.options?.clientId || rec?.id;
            return cid && !serverIds.has(cid) && !serverIds.has(rec?.id) && !pendingIds.has(cid);
          })
          .map((rec) => mapQueuedRecordToMessage(rec, uid))
          .filter(Boolean);
        const merged = [...serverMessages, ...recent, ...pending, ...queued];
        merged.sort((a, b) => toEpochMs(a.createdAt) - toEpochMs(b.createdAt));
        setMessages(merged);
        if (serverMessages.some((m) => m?.senderId && m.senderId !== uid)) {
          svc.markConversationDelivered?.(conversationId, uid)?.catch?.(
            logIgnored('src/screens/ChatScreen.jsx:delivered')
          );
        }
        return { success: true, messages: merged, hasMore: Boolean(res.hasMore), cached: Boolean(res.cached) };
      } else {
        // A service-level failure is not an empty thread. Surface it so the
        // user can retry instead of staring at a blank conversation.
        const msg = sanitizeChatError(res?.error, 'Could not load messages');
        if (messagesRef.current.length === 0) {
          setLoadError(msg);
        } else {
          setStreamState('error');
          setStreamError(msg);
        }
        return { success: false, error: msg };
      }
    } catch (err) {
      const safeMsg = sanitizeChatError(err, 'Failed to load messages');
      if (messagesRef.current.length === 0) {
        setLoadError(safeMsg);
      } else {
        setStreamState('error');
        setStreamError(sanitizeChatError(err, 'Could not refresh latest messages'));
      }
      return { success: false, error: safeMsg };
    } finally {
      setLoading(false);
    }
  }, [conversationId, uid]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe = () => {};

    // Hydrate warm thread or route seed synchronously if present for this conversationId
    const warm = uid && conversationId ? readWarmThread(uid, conversationId) : null;
    const seedForRoute =
      seededConversation && seededConversation.id === conversationId
        ? seededConversation
        : null;
    const instantConv = warm?.conversation ?? seedForRoute ?? null;
    setLoading(!instantConv);
    setLoadError(null);
    setConversation(instantConv);
    setPeerMeta(null);
    setPresence(
      seedForRoute?.presenceOnline !== undefined
        ? {
            isOnline: Boolean(seedForRoute.presenceOnline),
            lastActive: seedForRoute.presenceLastActive || null,
          }
        : null
    );
    setPresenceResolved(false);
    setMessages(filterLiveMessages(Array.isArray(warm?.messages) ? warm.messages : []));
    setTypingUsers({});
    setReplyTo(null);
    setEditingMessage(null);
    setUploadProgress(null);
    setDeleteTarget(null);
    setHistoryModal(null);
    setRequestNotice(null);
    setShowInfoPanel(false);
    setSearchQuery('');
    setSearchResults(null);
    setShowInlineSearch(false);
    setInlineSearchQuery('');
    setInlineSearchIndex(0);
    setPinnedMessages([]);
    setPinnedBannerIndex(0);
    setPinnedIds([]);
    setSharedMedia([]);
    setSharedFiles([]);
    setSharedLinks([]);
    setSharedContentItems([]);
    setSavedIds({});
    setSavedMessages([]);
    setOpenedViewOnceIds({});
    setActiveViewOnce(null);
    setNewSinceScroll(0);
    setAtBottom(true);
    setScheduledMessages([]);
    setShowScheduledModal(false);
    setSelectionMode(false);
    setSelectedIds({});
    setInfoTarget(null);
    setLightboxMediaId(null);
    setDroppedFiles(null);
    setIsDraggingFiles(false);
    dragDepthRef.current = 0;
    pendingRef.current.clear();
    localToServerRef.current.clear();
    recentlySentRef.current.clear();
    initialScrollDoneRef.current = false;
    activeUploadLocalIdRef.current = null;
    if (uploadTaskRef.current?.cancel) {
      try {
        uploadTaskRef.current.cancel();
      } catch (error) { logIgnored('src/screens/ChatScreen.jsx:514')(error);
        /* noop */
      }
      uploadTaskRef.current = null;
    }

    (async () => {
      if (!conversationId || !uid) {
        setLoading(false);
        return;
      }
      try {
        const svc = getMessagingService();
        const conv = await svc.getConversation(conversationId, {
          cacheFirst: Boolean(seedForRoute),
          ...(seedForRoute ? { seedConversation: seedForRoute } : {}),
        });
        if (!cancelled) {
          if (conv.success) {
            setConversation(conv.conversation);
            if (Array.isArray(conv.conversation?.pinnedMessages)) {
              setPinnedIds(conv.conversation.pinnedMessages);
            }
          } else {
            // Security / block gate: fail closed and immediately purge any cached warm thread
            removeWarmThread(uid, conversationId);
            setConversation(null);
            setMessages([]);
            setPinnedIds([]);
            setLoadError(conv.error || 'Conversation not found');
            setLoading(false);
            return;
          }
        }

        const resolvedConv = conv.success ? conv.conversation : null;
        const loadOutcome = await loadMessages(resolvedConv, { cacheFirst: true });
        if (!loadOutcome?.success) {
          __log.debug('[Chat] initial message load failed; realtime subscription remains active');
        }

        // Best-effort load of sender's scheduled messages for this conversation
        svc.getScheduledMessages?.(conversationId, uid)?.then?.((schedRes) => {
          if (!cancelled && schedRes?.success && Array.isArray(schedRes.scheduled)) {
            setScheduledMessages(schedRes.scheduled);
          }
        })?.catch?.((e) => __log.warn('[Chat] scheduled messages load skipped', e?.message));

        if (cancelled) return;

        unsubscribe = svc.subscribeToConversation(conversationId, uid, (event) => {
          if (cancelled) return;
          if (event.type === 'subscription_state') {
            setStreamState(event.state || 'live');
            setStreamError(event.error ? sanitizeChatError(event.error) : null);
          } else if (event.type === 'subscription_error') {
            setStreamState((prev) => (prev === 'reconnecting' ? 'reconnecting' : 'error'));
            setStreamError(sanitizeChatError(event.message || event.error, 'Connection interrupted'));
          } else if (event.type === 'conversation_updated') {
            setConversation(event.conversation);
            if (Array.isArray(event.conversation?.pinnedMessages)) {
              setPinnedIds(event.conversation.pinnedMessages);
            }
          } else if (event.type === 'typing_update') {
            setTypingUsers((prev) => ({ ...prev, ...(event.typing || {}) }));
          } else if (event.type === 'new_message') {
            const incoming = event.message;
            if (incoming && (!Array.isArray(incoming.deletedFor) || !incoming.deletedFor.includes(uid))) {
              if (incoming.id && pendingRef.current.has(incoming.id)) {
                pendingRef.current.delete(incoming.id);
              }
              if (incoming.id) recentlySentRef.current.delete(incoming.id);
              setMessages((prev) => mergeAndSortMessages(prev, incoming, localToServerRef.current, uid));
              if (incoming.senderId && incoming.senderId !== uid) {
                svc.markConversationDelivered?.(conversationId, uid)?.catch?.(
                  logIgnored('src/screens/ChatScreen.jsx:delivered-live')
                );
              }
            }
          } else if (event.type === 'message_updated' && event.message) {
            const updated = event.message;
            if (updated.id) recentlySentRef.current.delete(updated.id);
            setMessages((prev) => mergeAndSortMessages(prev, updated, localToServerRef.current, uid));
          } else if (event.type === 'message_removed' && event.messageId) {
            setMessages((prev) => prev.filter((m) => m.id !== event.messageId));
          }
        }, resolvedConv ? { conversation: resolvedConv } : undefined);
        if (cancelled) {
          unsubscribe();
          unsubscribe = () => {};
        }
      } catch (err) {
        if (!cancelled) {
          const errCode = String(err?.code || '').toLowerCase();
          const errMsg = String(err?.message || '').toLowerCase();
          const isAccessDenied = errCode.includes('permission-denied') || errMsg.includes('not a participant') || errMsg.includes('access denied');
          if (isAccessDenied) {
            removeWarmThread(uid, conversationId);
            setConversation(null);
            setMessages([]);
            setPinnedIds([]);
          }
          if (messagesRef.current.length === 0 || isAccessDenied) {
            setLoadError(sanitizeChatError(err, 'Failed to open conversation'));
          } else {
            setStreamState('error');
            setStreamError(sanitizeChatError(err, 'Live updates paused'));
          }
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        unsubscribe();
      } catch (error) { logIgnored('src/screens/ChatScreen.jsx:628')(error);
        /* noop */
      }
    };
  }, [conversationId, uid, loadMessages, streamNonce, seededConversation]);

  // Listen to OfflineMessageQueue transitions so queued ("Waiting for internet")
  // messages automatically promote to Sent without manual retry prompts.
  useEffect(() => {
    if (!conversationId || !uid) return undefined;
    const svc = getMessagingService();
    if (!svc?.offlineQueue?.onStatus) return undefined;
    return svc.offlineQueue.onStatus((event) => {
      if (!event || event.conversationId !== conversationId) return;
      const targetId = event.originalId || event.message?.options?.clientId || event.messageId || event.id;
      const serverMessageId = event.status === 'sent' ? (event.messageId || targetId) : null;
      const recordObj = event.message || event.record || null;

      if (event.status === 'queued' || event.status === 'sending') {
        const mapped = mapQueuedRecordToMessage(recordObj, uid);
        setMessages((prev) => {
          const exists = prev.some((m) => m.id === targetId || (event.messageId && m.id === event.messageId));
          if (!exists) {
            return mapped ? [...prev, mapped].sort((a, b) => toEpochMs(a.createdAt) - toEpochMs(b.createdAt)) : prev;
          }
          return prev.map((m) =>
            m.id === targetId || (event.messageId && m.id === event.messageId)
              ? {
                  ...m,
                  _queued: event.status === 'queued',
                  _pending: event.status === 'sending',
                  _failed: false,
                  _persisted: false,
                  deliveryState: event.status === 'sending' ? MESSAGE_DELIVERY_STATES.SENDING : MESSAGE_DELIVERY_STATES.QUEUED,
                }
              : m
          );
        });
      } else if (event.status === 'sent') {
        const finalId = serverMessageId || targetId;
        if (serverMessageId && targetId && serverMessageId !== targetId) {
          localToServerRef.current.set(targetId, serverMessageId);
        }
        pendingRef.current.delete(targetId);
        setMessages((prev) => {
          const alreadyHasServer = Boolean(
            serverMessageId &&
            targetId &&
            serverMessageId !== targetId &&
            prev.some((m) => m.id === serverMessageId)
          );
          return prev
            .filter((m) => !(alreadyHasServer && m.id === targetId))
            .map((m) =>
              m.id === targetId || (serverMessageId && m.id === serverMessageId)
                ? {
                    ...m,
                    id: finalId,
                    _local: false,
                    _queued: false,
                    _pending: false,
                    _failed: false,
                    _persisted: true,
                    _awaitingServerTimestamp: true,
                    deliveryState: MESSAGE_DELIVERY_STATES.PERSISTED,
                  }
                : m
            );
        });
      } else if (event.status === 'cancelled') {
        setMessages((prev) => prev.filter((m) => m.id !== targetId && m.id !== event.messageId));
      } else if (event.status === 'failed') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetId || (event.messageId && m.id === event.messageId)
              ? {
                  ...m,
                  _queued: false,
                  _pending: false,
                  _failed: true,
                  _error: event.error || 'Could not send',
                }
              : m
          )
        );
      }
    });
  }, [conversationId, uid]);

  // Scroll to bottom ONLY when the user is already at the bottom; otherwise
  // count the new messages and show a jump-to-latest pill (spec §51).
  useEffect(() => {
    if (!atBottom || messages.length === 0) return;
    const isInitialSnap = !initialScrollDoneRef.current;
    try {
      messagesEndRef.current?.scrollIntoView?.({
        behavior: isInitialSnap ? 'auto' : 'smooth',
        block: 'end',
      });
      initialScrollDoneRef.current = true;
    } catch (error) { logIgnored('src/screens/ChatScreen.jsx:728')(error);
      /* noop */
    }
    setNewSinceScroll(0);
  }, [messages.length, atBottom]);

  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // Mobile virtual keyboard viewport adaptation (prevents iOS/Android composer clipping)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return undefined;
    const vv = window.visualViewport;
    const containerEl = chatContainerRef.current;
    let rafId = null;
    let settleTimers = [];

    const syncViewport = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const container = chatContainerRef.current;
        if (!container) return;
        const keyboardLikelyOpen = vv.height < window.innerHeight - 80;
        setKeyboardOpen((prev) => (prev === keyboardLikelyOpen ? prev : keyboardLikelyOpen));
        if (keyboardLikelyOpen) {
          const rect = container.getBoundingClientRect();
          const visibleTop = Math.max(rect.top, vv.offsetTop);
          const available = Math.max(220, Math.round(vv.offsetTop + vv.height - visibleTop));
          container.style.setProperty('--chat-vvh', `${available}px`);
          if (atBottomRef.current) {
            try {
              messagesEndRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'end' });
            } catch (error) { logIgnored('src/screens/ChatScreen.jsx:759')(error); /* noop */ }
          }
        } else {
          container.style.removeProperty('--chat-vvh');
        }
      });
    };

    const handleComposerFocus = () => {
      settleTimers.forEach((t) => clearTimeout(t));
      settleTimers = [
        setTimeout(syncViewport, 80),
        setTimeout(syncViewport, 280),
      ];
    };

    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    window.addEventListener('arvdoul:chat-input-focus', handleComposerFocus);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      settleTimers.forEach((t) => clearTimeout(t));
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
      window.removeEventListener('arvdoul:chat-input-focus', handleComposerFocus);
      containerEl?.style?.removeProperty('--chat-vvh');
    };
  }, []);

  const bottomCountRef = useRef(0);
  const handleScroll = useCallback(() => {
    const el = mainRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nowAtBottom = distanceFromBottom < 120;
    atBottomRef.current = nowAtBottom;
    setAtBottom(nowAtBottom);
    if (nowAtBottom) {
      bottomCountRef.current = messagesRef.current?.length || 0;
      setNewSinceScroll(0);
    }
    if (el.scrollTop < 80 && initialScrollDoneRef.current) {
      loadOlderRef.current?.();
    }
  }, []);

  // Count messages arriving while scrolled up (spec §51 jump-to-latest).
  useEffect(() => {
    if (!atBottom) {
      const total = messages.length;
      const newCount = Math.max(0, total - bottomCountRef.current);
      if (newCount > 0) setNewSinceScroll(newCount);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length]);

  // Reconnect: when the browser comes back online, drop stale optimistic
  // messages (the real ones arrive via the realtime subscription) and reload.
  useEffect(() => {
    const goOnline = () => {
      setStreamState('reconnecting');
      setStreamError(null);
      pendingRef.current.clear();
      setMessages((prev) => prev.filter((m) => !m._local || m._failed || m._queued));
      const svc = getMessagingService();
      svc.offlineQueue?.sync?.().catch?.(logIgnored('src/screens/ChatScreen.jsx:750'));
      svc.getMessages(conversationId, { limit: 50, deferReactions: true, cacheFirst: false }).then((res) => {
        if (res?.success) {
          const serverMessages = res.messages || [];
          const serverIds = new Set(serverMessages.map((m) => m.id));
          const nowMs = Date.now();
          for (const [recentId, entry] of recentlySentRef.current.entries()) {
            if (serverIds.has(recentId) || !entry || (nowMs - entry.atMs) > 60000) {
              recentlySentRef.current.delete(recentId);
            }
          }
          const recent = Array.from(recentlySentRef.current.values())
            .map((entry) => entry.message)
            .filter((m) => m?.id && !serverIds.has(m.id));
          setMessages((prev) => {
            const stillQueued = prev.filter((m) => (m._queued || m.deliveryState === MESSAGE_DELIVERY_STATES.QUEUED) && !serverIds.has(m.id));
            const seen = new Set([...serverIds, ...recent.map((m) => m.id)]);
            const merged = [...serverMessages, ...recent, ...stillQueued.filter((m) => !seen.has(m.id))];
            merged.sort((a, b) => toEpochMs(a.createdAt) - toEpochMs(b.createdAt));
            return merged;
          });
          setStreamState('live');
        }
      }).catch((e) => {
        __log.warn('Reconnect message reload failed', e?.message);
        setStreamState('error');
        setStreamError(sanitizeChatError(e, 'Reconnect failed'));
      });
    };
    const goOffline = () => {
      setStreamState('offline');
      setStreamError('Offline — messages will queue until reconnected.');
    };
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    const onConvUpdated = (e) => {
      const targetId = e?.detail?.conversationId;
      if (targetId && targetId !== conversationId) return;
      setThemeConfig(getConversationThemeConfig(uid || uidSeed, conversationId));
      getMessagingService().getConversation(conversationId, { cacheFirst: false }).then((res) => {
        if (res?.success && res.conversation) {
          setConversation(res.conversation);
        }
      }).catch(logIgnored('src/screens/ChatScreen.jsx:781'));
    };
    window.addEventListener('arvdoul:conversation-updated', onConvUpdated);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('arvdoul:conversation-updated', onConvUpdated);
    };
  }, [conversationId, uid, uidSeed]);

  // Track browser tab visibility so read receipts and reaction polling stay honest.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
    const syncVisibility = () => {
      setIsTabVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('focus', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('focus', syncVisibility);
    };
  }, []);

  // Lightweight visible-tab reaction sync for active threads without adding another Firestore listener.
  useEffect(() => {
    if (!conversationId || !uid || !isTabVisible) return undefined;
    let cancelled = false;
    const syncRecentReactions = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const recentMsgs = messagesRef.current
        .filter((m) => m?.id && !m._local && !m.isDeleted)
        .slice(-30);
      if (recentMsgs.length === 0) return;
      try {
        const reactionsMap = await getMessagingService().loadMessageReactions?.(conversationId, recentMsgs);
        if (cancelled || !reactionsMap || typeof reactionsMap.get !== 'function' || reactionsMap.size === 0) return;
        setMessages((prev) => {
          let changed = false;
          const next = prev.map((m) => {
            if (!reactionsMap.has(m.id)) return m;
            const nextReactions = reactionsMap.get(m.id) || {};
            const prevJson = JSON.stringify(m.reactions || {});
            const nextJson = JSON.stringify(nextReactions);
            if (prevJson === nextJson) return m;
            changed = true;
            return { ...m, reactions: nextReactions };
          });
          return changed ? next : prev;
        });
      } catch (error) { logIgnored('src/screens/ChatScreen.jsx:919')(error);
        /* best-effort visible-tab reaction sync */
      }
    };

    // Fetch the recent reaction snapshot once when the thread becomes active.
    // Message and reaction mutations update local state through their normal
    // write paths; avoid a recurring collection-group read every 15–30 seconds.
    syncRecentReactions();
    return () => {
      cancelled = true;
    };
  }, [conversationId, uid, isTabVisible]);

  // Conversation-level read position (spec §17): ONE debounced write marks
  // everything up to the latest message as read — only when tab is visible and at bottom.
  const readTimerRef = useRef(null);
  const lastReadMsgIdRef = useRef(null);
  const newestMessageId = messages.length ? messages[messages.length - 1]?.id : null;
  const newestMessageIdRef = useRef(newestMessageId);
  const isTabVisibleRef = useRef(isTabVisible);
  const atBottomRef = useRef(atBottom);
  newestMessageIdRef.current = newestMessageId;
  isTabVisibleRef.current = isTabVisible;
  atBottomRef.current = atBottom;

  const scheduleMarkAsRead = useCallback(() => {
    const targetMsgId = newestMessageIdRef.current;
    if (!conversationId || !uid || !targetMsgId || !isTabVisibleRef.current || !atBottomRef.current) return undefined;
    if (lastReadMsgIdRef.current === targetMsgId) return undefined;
    if (readTimerRef.current) clearTimeout(readTimerRef.current);
    readTimerRef.current = setTimeout(() => {
      lastReadMsgIdRef.current = targetMsgId;
      patchWarmConversationUnread(uid, conversationId, 0);
      getMessagingService().markConversationAsRead(conversationId, uid).catch((e) => {
        lastReadMsgIdRef.current = null;
        __log.warn('[Chat] mark-as-read failed; unread badge may be stale', e?.message);
      });
    }, 500);
    return () => { if (readTimerRef.current) clearTimeout(readTimerRef.current); };
  }, [conversationId, uid]);

  useEffect(() => {
    return scheduleMarkAsRead();
  }, [conversationId, uid, newestMessageId, scheduleMarkAsRead]);

  useEffect(() => {
    return scheduleMarkAsRead();
  }, [isTabVisible, atBottom, scheduleMarkAsRead]);

  const reconcileSentMessage = useCallback((localId, res) => {
    if (res?.offlineQueued) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === localId
            ? {
                ...m,
                _pending: false,
                _queued: true,
                _failed: false,
                _persisted: false,
                _awaitingServerTimestamp: true,
                deliveryState: MESSAGE_DELIVERY_STATES.QUEUED,
              }
            : m
        )
      );
      return;
    }
    pendingRef.current.delete(localId);
    const serverId = res?.messageId || res?.message?.id || null;
    if (serverId) localToServerRef.current.set(localId, serverId);
    const finalId = serverId || localId;
    const baseLocal = messagesRef.current.find((m) => m.id === localId) || null;
    // `res.message` is the object passed to transaction.set, so its
    // `createdAt`/`updatedAt` are serverTimestamp() sentinels. Spreading those
    // over the optimistic Date makes `toEpochMs` return null and the new bubble
    // sorts to the top of the thread. Keep the local timestamps until the live
    // snapshot replaces them.
    const {
      createdAt: _serverCreatedAt,
      updatedAt: _serverUpdatedAt,
      ...serverMessageFields
    } = (res?.message && typeof res.message === 'object') ? res.message : {};
    const reconciledPatch = {
      ...serverMessageFields,
      id: finalId,
      _local: false,
      _pending: false,
      _queued: false,
      _failed: false,
      _persisted: true,
      _awaitingServerTimestamp: true,
      deliveryState: res?.deliveryState || MESSAGE_DELIVERY_STATES.PERSISTED,
    };
    if (baseLocal || res?.message) {
      recentlySentRef.current.set(finalId, {
        message: { ...(baseLocal || {}), ...reconciledPatch },
        atMs: Date.now(),
      });
    }
    setMessages((prev) =>
      prev.map((m) => (m.id === localId ? { ...m, ...reconciledPatch } : m))
    );
  }, []);

  const handleSendMessage = useCallback(
    async (data) => {
      if (data?.type === 'edit_commit') {
        const trimmed = String(data.content || '').trim();
        if (!conversationId || !uid || !data.messageId || !trimmed) {
          return { success: false, failed: true };
        }
        const targetId = data.messageId;
        const prevSnapshot = messagesRef.current.find((m) => m.id === targetId) || null;
        const editSnapshot = editingMessage;
        const isLatestMsg = messagesRef.current.length > 0 && messagesRef.current[messagesRef.current.length - 1]?.id === targetId;

        // Optimistically update message text right away
        setMessages((prev) =>
          prev.map((m) => (m.id === targetId ? { ...m, content: trimmed, isEdited: true } : m))
        );
        setEditingMessage(null);
        if (isLatestMsg) {
          patchWarmConversationPreview(uid, conversationId, {
            preview: trimmed,
            type: prevSnapshot?.type || 'text',
            senderId: prevSnapshot?.senderId || uid,
            timestamp: prevSnapshot?.createdAt || new Date(),
            moveToTop: false,
          });
        }

        const msg = prevSnapshot || { id: targetId };
        try {
          await getMessagingService().editMessage(msg.id, conversationId, uid, trimmed);
          toastSuccess('Message updated');
          return { success: true };
        } catch (err) {
          if (prevSnapshot) {
            setMessages((prev) => prev.map((m) => (m.id === targetId ? prevSnapshot : m)));
          }
          if (editSnapshot) setEditingMessage(editSnapshot);
          toastError(err?.message || 'Could not update message');
          return { success: false, failed: true };
        }
      }

      const msgType = data?.type || 'text';
      const isPoll = msgType === 'poll' && Boolean(data?.pollQuestion || data?.content) && Array.isArray(data?.pollOptions);
      const hasBody = Boolean(data?.content?.trim?.() || data?.media?.url || data?.location || isPoll);
      if (!conversationId || !uid || !hasBody) return { success: false, cancelled: true };
      const localId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const payload = {
        type: msgType,
        content: data.content,
        ...(data.media ? { media: data.media } : {}),
        ...(data.location ? { location: data.location } : {}),
        ...(isPoll
          ? {
              pollQuestion: data.pollQuestion || data.content,
              pollOptions: data.pollOptions,
              allowMultiple: Boolean(data.allowMultiple),
              anonymousVotes: Boolean(data.anonymousVotes),
            }
          : {}),
        ...(replyTo
          ? {
              replyTo: {
                messageId: replyTo.id,
                senderId: replyTo.senderId,
                senderName: replyTo.senderName,
                contentPreview: (replyTo.content || '').slice(0, 80),
              },
            }
          : {}),
      };

      const optimisticCreatedAt = new Date();
      pendingRef.current.set(localId, { conversationId, createdAt: optimisticCreatedAt, data: { ...data, type: msgType } });
      if (uid && conversationId) {
        clearScopedDraft(uid, conversationId);
        const optimisticPreview = isPoll
          ? `Poll: ${data.pollQuestion || data.content}`
          : typeof data.content === 'string'
            ? data.content
            : '';
        patchWarmConversationPreview(uid, conversationId, {
          preview: optimisticPreview,
          type: msgType,
          senderId: uid,
          timestamp: optimisticCreatedAt,
        });
      }
      const replySnapshot = replyTo;
      if (replySnapshot) setReplyTo(null);
      setMessages((prev) => [
        ...prev,
        {
          id: localId,
          _local: true,
          _pending: true,
          _awaitingServerTimestamp: true,
          deliveryState: MESSAGE_DELIVERY_STATES.SENDING,
          senderId: uid,
          type: msgType,
          content: data.content,
          media: data.media || null,
          ...(isPoll
            ? {
                pollQuestion: data.pollQuestion || data.content,
                pollOptions: data.pollOptions,
                allowMultiple: Boolean(data.allowMultiple),
                anonymousVotes: Boolean(data.anonymousVotes),
              }
            : {}),
          replyTo: replySnapshot ? { messageId: replySnapshot.id, senderName: replySnapshot.senderName, content: replySnapshot.content } : null,
          createdAt: optimisticCreatedAt,
        },
      ]);
      try {
        const res = await getMessagingService().sendMessage(conversationId, payload, {
          idempotencyKey: localId,
          clientId: localId,
        });
        reconcileSentMessage(localId, res);
        // Sending ends the typing burst; otherwise the peer keeps seeing
        // "typing…" until the 4s expiry timer even though the message arrived.
        getMessagingService().sendTypingIndicator?.(conversationId, uid, false).catch?.(
          logIgnored('src/screens/ChatScreen.jsx:typing-stop')
        );
        if (!res?.offlineQueued && uid && conversationId) {
          patchWarmConversationPreview(uid, conversationId, {
            preview: typeof data.content === 'string' ? data.content : '',
            type: msgType,
            senderId: uid,
            timestamp: new Date(),
          });
        }
        return { success: true, messageId: res?.messageId || localId, res };
      } catch (err) {
        pendingRef.current.delete(localId);
        if (err?.code === 'messaging/request-sent') {
          setMessages((prev) => prev.filter((m) => m.id !== localId));
          setRequestNotice('Message request sent. It will deliver once accepted.');
          toastSuccess('Message request sent');
          return { success: false, requestSent: true };
        }
        toastError(err.message || 'Failed to send message');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === localId
              ? {
                  ...m,
                  _pending: false,
                  _failed: true,
                  _error: err?.message || 'Failed to send',
                  _retryPayload: payload,
                  _retryIdempotencyKey: localId,
                }
              : m
          )
        );
        return { success: false, failed: true, error: err };
      }
    },
    [conversationId, uid, reconcileSentMessage, replyTo, editingMessage]
  );

  const handleVotePoll = useCallback(
    async (messageId, optionIndices) => {
      if (!conversationId || !uid || !messageId) return;
      const targetMsg = messagesRef.current.find((m) => m.id === messageId);
      const prevResults = targetMsg?.pollResults || null;
      const opts = Array.isArray(targetMsg?.pollOptions) ? targetMsg.pollOptions : [];
      const prevMyVotes = new Set(Array.isArray(prevResults?.myVotes) ? prevResults.myVotes : []);
      const nextMyVotes = new Set(Array.isArray(optionIndices) ? optionIndices : []);

      // Optimistic poll tally update
      const baseOptions = opts.map((label, idx) => {
        const existing = prevResults?.options?.[idx];
        let count = Number(existing?.count || 0);
        if (prevMyVotes.has(idx) && !nextMyVotes.has(idx)) count = Math.max(0, count - 1);
        if (!prevMyVotes.has(idx) && nextMyVotes.has(idx)) count += 1;
        return { index: idx, label, count, percentage: 0 };
      });
      const prevVoters = Number(prevResults?.totalVotes || 0);
      const hadVote = prevMyVotes.size > 0;
      const hasVote = nextMyVotes.size > 0;
      const optimisticTotal = Math.max(0, prevVoters + (hasVote && !hadVote ? 1 : !hasVote && hadVote ? -1 : 0));
      const optimisticSum = baseOptions.reduce((s, o) => s + o.count, 0);
      const optimisticResults = {
        options: baseOptions.map((o) => ({
          ...o,
          percentage: optimisticSum > 0 ? Math.round((o.count / optimisticSum) * 100) : 0,
        })),
        totalVotes: optimisticTotal,
        myVotes: Array.from(nextMyVotes),
      };

      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pollResults: optimisticResults } : m)));
      try {
        const svc = getMessagingService();
        const res = await svc.voteMessagePoll?.(conversationId, messageId, uid, Array.from(nextMyVotes), {
          createdAt: targetMsg?.createdAt,
        });
        if (res?.results) {
          setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pollResults: res.results } : m)));
        }
      } catch (err) {
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pollResults: prevResults } : m)));
        toastError(err?.message || 'Could not record vote');
      }
    },
    [conversationId, uid]
  );

  const handleClosePoll = useCallback(
    async (messageId) => {
      if (!conversationId || !uid || !messageId) return;
      const targetMsg = messagesRef.current.find((m) => m.id === messageId);
      try {
        await getMessagingService().closeMessagePoll?.(conversationId, messageId, uid, {
          createdAt: targetMsg?.createdAt,
        });
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, pollClosed: true } : m)));
        toastSuccess('Poll closed');
      } catch (err) {
        toastError(err?.message || 'Could not close poll');
      }
    },
    [conversationId, uid]
  );

  const loadScheduledMessages = useCallback(async () => {
    if (!conversationId || !uid) return;
    try {
      const res = await getMessagingService().getScheduledMessages?.(conversationId, uid);
      if (res?.success && Array.isArray(res.scheduled)) {
        setScheduledMessages(res.scheduled);
      }
    } catch (err) {
      __log.warn('[Chat] refresh scheduled messages failed', err?.message);
    }
  }, [conversationId, uid]);

  const handleScheduleMessage = useCallback(
    async (data) => {
      const scheduledFor = data?.scheduledFor || data?.scheduleAt;
      if (!conversationId || !uid || !scheduledFor) return { success: false };
      try {
        const svc = getMessagingService();
        const isPoll = data.type === 'poll' && Array.isArray(data.pollOptions);
        const payload = {
          senderId: uid,
          type: data.type || 'text',
          content: data.content,
          scheduledFor,
          ...(isPoll
            ? {
                pollQuestion: data.pollQuestion || data.content,
                pollOptions: data.pollOptions,
                allowMultiple: Boolean(data.allowMultiple),
                anonymousVotes: Boolean(data.anonymousVotes),
              }
            : {}),
          ...(replyTo
            ? {
                replyTo: {
                  messageId: replyTo.id,
                  senderId: replyTo.senderId,
                  senderName: replyTo.senderName,
                  contentPreview: (replyTo.content || '').slice(0, 80),
                },
              }
            : {}),
        };
        const res = await svc.scheduleMessage?.(conversationId, payload);
        if (res?.success) {
          setReplyTo(null);
          await loadScheduledMessages();
          toastSuccess('Message scheduled');
          return { success: true };
        }
        toastError(res?.error || 'Could not schedule message');
        return { success: false };
      } catch (err) {
        toastError(err?.message || 'Could not schedule message');
        return { success: false, error: err };
      }
    },
    [conversationId, uid, replyTo, loadScheduledMessages]
  );

  const handleSendScheduledNow = useCallback(
    async (scheduleId) => {
      if (!scheduleId) return;
      try {
        const svc = getMessagingService();
        const res = await svc.sendScheduledMessageNow?.(scheduleId);
        if (res?.success) {
          setScheduledMessages((prev) => prev.filter((s) => s.id !== scheduleId));
          toastSuccess('Scheduled message sent');
          loadMessages();
        }
      } catch (err) {
        toastError(err?.message || 'Failed to send scheduled message');
      }
    },
    [loadMessages]
  );

  const handleCancelScheduled = useCallback(
    async (scheduleId) => {
      if (!scheduleId || !uid) return;
      try {
        await getMessagingService().cancelScheduledMessage?.(scheduleId, uid);
        setScheduledMessages((prev) => prev.filter((s) => s.id !== scheduleId));
        toastSuccess('Scheduled message cancelled');
      } catch (err) {
        toastError(err?.message || 'Could not cancel scheduled message');
      }
    },
    [uid]
  );

  const handleSendMedia = useCallback(
    async ({ file, isVoice, durationSec, text: captionText, viewOnce }) => {
      if (!conversationId || !uid || !file) return { success: false, cancelled: true };
      const isVisual = file.type?.startsWith('image/') || file.type?.startsWith('video/');
      const isViewOnce = Boolean(viewOnce && !isVoice && isVisual);
      const type = isVoice
        ? 'voice'
        : isViewOnce
          ? (MESSAGING_CONFIG?.MESSAGE_TYPES?.VIEW_ONCE || 'view_once')
          : file.type?.startsWith('image/')
            ? 'image'
            : file.type?.startsWith('video/')
              ? 'video'
              : 'file';

      const cleanCaption = captionText?.trim?.() || '';
      const content = cleanCaption || (isViewOnce
        ? (file.type?.startsWith('video/') ? 'View-once video' : 'View-once photo')
        : '');
      const localId = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const mediaPayload = isViewOnce
        ? { file, mediaKind: file.type?.startsWith('video/') ? 'video' : 'image' }
        : isVoice && durationSec
          ? { file, durationSec }
          : { file };
      const payload = {
        type,
        ...(content ? { content } : {}),
        media: mediaPayload,
        ...(replyTo
          ? {
              replyTo: {
                messageId: replyTo.id,
                senderId: replyTo.senderId,
                senderName: replyTo.senderName,
                contentPreview: (replyTo.content || '').slice(0, 80),
              },
            }
          : {}),
      };

      pendingRef.current.set(localId, {
        conversationId,
        data: { type, content, media: mediaPayload },
      });
      if (uid && conversationId) {
        clearScopedDraft(uid, conversationId);
        patchWarmConversationPreview(uid, conversationId, {
          preview: content || `[${type}]`,
          type,
          senderId: uid,
          timestamp: new Date(),
        });
      }
      const replySnapshot = replyTo;
      if (replySnapshot) setReplyTo(null);
      setMessages((prev) => [
        ...prev,
        {
          id: localId,
          _local: true,
          _pending: true,
          _awaitingServerTimestamp: true,
          deliveryState: MESSAGE_DELIVERY_STATES.SENDING,
          senderId: uid,
          type,
          content,
          media: { fileName: file.name, isVoice, durationSec, mediaKind: mediaPayload.mediaKind },
          replyTo: replySnapshot ? { messageId: replySnapshot.id, senderName: replySnapshot.senderName, content: replySnapshot.content } : null,
          createdAt: new Date(),
        },
      ]);
      activeUploadLocalIdRef.current = localId;
      setUploadProgress({ fileName: file.name, percent: 0 });
      try {
        const res = await getMessagingService().sendMessage(conversationId, payload, {
          idempotencyKey: localId,
          clientId: localId,
          onProgress: (pct) => setUploadProgress({ fileName: file.name, percent: pct }),
          onUploadTask: (task) => {
            uploadTaskRef.current = task;
          },
        });
        reconcileSentMessage(localId, res);
        // Sending ends the typing burst; otherwise the peer keeps seeing
        // "typing…" until the 4s expiry timer even though the message arrived.
        getMessagingService().sendTypingIndicator?.(conversationId, uid, false).catch?.(
          logIgnored('src/screens/ChatScreen.jsx:typing-stop')
        );
        if (!res?.offlineQueued && uid && conversationId) {
          patchWarmConversationPreview(uid, conversationId, {
            preview: content || '',
            type,
            senderId: uid,
            timestamp: new Date(),
          });
        }
        return { success: true, messageId: res?.messageId || localId, res };
      } catch (err) {
        pendingRef.current.delete(localId);
        if (err?.code === 'storage/canceled') {
          setMessages((prev) => prev.filter((m) => m.id !== localId));
          toastSuccess('Upload cancelled');
          return { success: false, cancelled: true };
        }
        if (err?.code === 'messaging/request-sent') {
          setMessages((prev) => prev.filter((m) => m.id !== localId));
          setRequestNotice('Message request sent. It will deliver once accepted.');
          return { success: false, requestSent: true };
        }
        toastError(err.message || 'Failed to send media');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === localId
              ? {
                  ...m,
                  _pending: false,
                  _failed: true,
                  _error: err?.message || 'Upload failed',
                  _retryPayload: payload,
                  _retryIdempotencyKey: localId,
                }
              : m
          )
        );
        return { success: false, failed: true, error: err };
      } finally {
        if (activeUploadLocalIdRef.current === localId) {
          activeUploadLocalIdRef.current = null;
        }
        setUploadProgress(null);
        uploadTaskRef.current = null;
      }
    },
    [conversationId, uid, reconcileSentMessage, replyTo]
  );

  const handleCancelUpload = useCallback(() => {
    if (uploadTaskRef.current?.cancel) {
      try {
        uploadTaskRef.current.cancel();
      } catch (error) { logIgnored('src/screens/ChatScreen.jsx:1488')(error);
        /* noop */
      }
    }
    const cancellingLocalId = activeUploadLocalIdRef.current;
    if (cancellingLocalId) {
      pendingRef.current.delete(cancellingLocalId);
      setMessages((prev) => prev.filter((m) => !(m.id === cancellingLocalId && m._pending)));
      activeUploadLocalIdRef.current = null;
    }
    uploadTaskRef.current = null;
    setUploadProgress(null);
  }, []);

  const handleRetryMessage = useCallback(
    async (msg) => {
      if (!conversationId || !uid || !msg?._retryPayload) return;
      const localId = msg.id;
      setMessages((prev) =>
        prev.map((m) => (m.id === localId ? { ...m, _pending: true, _failed: false, _error: null } : m))
      );
      try {
        const res = await getMessagingService().sendMessage(conversationId, msg._retryPayload, {
          idempotencyKey: msg._retryIdempotencyKey || localId,
        });
        reconcileSentMessage(localId, res);
      } catch (err) {
        toastError(err?.message || 'Retry failed');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === localId
              ? { ...m, _pending: false, _failed: true, _error: err?.message || 'Failed to send' }
              : m
          )
        );
      }
    },
    [conversationId, uid, reconcileSentMessage]
  );

  const handleRemoveFailed = useCallback((msg) => {
    if (!msg?.id) return;
    pendingRef.current.delete(msg.id);
    setMessages((prev) => prev.filter((m) => m.id !== msg.id));
  }, []);

  const handleConfirmConversationAction = useCallback(async () => {
    if (!conversationId || !uid || !convActionModal || runningConvAction) return;
    setRunningConvAction(true);
    try {
      const svc = getMessagingService();
      if (convActionModal === 'clear') {
        await svc.clearConversationHistory(conversationId, uid);
        setMessages([]);
        setPinnedIds([]);
        setPinnedMessages([]);
        setSharedMedia([]);
        setSharedFiles([]);
        setSharedLinks([]);
        setSharedContentItems([]);
        setSavedMessages([]);
        setHasMoreOlder(false);
        setConvActionModal(null);
        setShowInfoPanel(false);
        toastSuccess('Chat history cleared');
      } else if (convActionModal === 'delete') {
        await svc.deleteConversation(conversationId, uid);
        setConvActionModal(null);
        setShowInfoPanel(false);
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('arvdoul:conversation_deleted', { detail: { conversationId } }));
        }
        toastSuccess('Chat deleted');
        navigate('/messages');
      }
    } catch (err) {
      toastError(err?.message || 'Action failed');
    } finally {
      setRunningConvAction(false);
    }
  }, [conversationId, uid, convActionModal, runningConvAction, navigate]);

  const handleOpenViewOnce = useCallback(
    async (msg) => {
      if (!msg?.id || !conversationId || !uid) return;
      setActiveViewOnce(msg);
      setOpenedViewOnceIds((prev) => ({ ...prev, [msg.id]: true }));
      try {
        await getMessagingService().viewOnceMessage?.(msg.id, conversationId, uid, {
          createdAt: msg.createdAt,
        });
      } catch (error) { logIgnored('src/screens/ChatScreen.jsx:1579')(error);
        /* local opened state remains authoritative for this view session */
      }
    },
    [conversationId, uid]
  );

  const handleReaction = useCallback(
    async (messageId, reaction) => {
      if (!conversationId || !uid || !messageId || !reaction) return;
      const prevMsg = messagesRef.current.find((m) => m.id === messageId);
      const prevReactions = prevMsg?.reactions ? { ...prevMsg.reactions } : {};
      const nextReactions = { ...prevReactions };
      if (nextReactions[uid] === reaction) {
        delete nextReactions[uid];
      } else {
        nextReactions[uid] = reaction;
      }

      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: nextReactions } : m))
      );

      try {
        await getMessagingService().reactToMessage(conversationId, messageId, uid, reaction);
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, reactions: prevReactions } : m))
        );
        toastError(err?.message || 'Failed to react');
      }
    },
    [conversationId, uid]
  );

  const handleTyping = useCallback(() => {
    if (!conversationId || !uid) return;
    try {
      getMessagingService().sendTypingIndicator?.(conversationId, uid).catch?.(
        logIgnored('src/screens/ChatScreen.jsx:typing-start')
      );
    } catch (err) {
      logIgnored('src/screens/ChatScreen.jsx:typing-start')(err);
    }
  }, [conversationId, uid]);

  // Derived UI
  const participantsKey = (conversation?.participants || []).join(',');
  const otherParticipants = useMemo(() => {
    if (!participantsKey || !uid) return [];
    return participantsKey.split(',').filter((p) => p && p !== uid);
  }, [participantsKey, uid]);

  const [participantProfiles, setParticipantProfiles] = useState({});
  useEffect(() => {
    if (!otherParticipants.length) {
      setParticipantProfiles({});
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const { getSocialGraphService } = await import('../services/socialGraphService.js');
        const hydrated = await getSocialGraphService().hydrateProfiles(otherParticipants.slice(0, 30), { viewerId: uid });
        if (cancelled || !hydrated) return;
        const next = {};
        if (hydrated instanceof Map) {
          for (const [id, prof] of hydrated.entries()) {
            if (prof) next[id] = prof;
          }
        } else if (Array.isArray(hydrated)) {
          for (const prof of hydrated) {
            const id = prof?.id || prof?.uid;
            if (id) next[id] = prof;
          }
        }
        setParticipantProfiles(next);
      } catch (err) {
        __log.warn('ChatScreen: participant mention hydration skipped', err?.message);
      }
    })();
    return () => { cancelled = true; };
  }, [otherParticipants, uid]);

  const resolveParticipantProfile = useCallback(
    (pid) => {
      if (!pid) return null;
      const fromHydrated = participantProfiles?.[pid];
      const pd = conversation?.participantDetails;
      const fromDetails = Array.isArray(pd)
        ? pd.find((entry) => (entry?.uid || entry?.id) === pid)
        : (pd && typeof pd === 'object' ? pd[pid] : null);
      const displayName = pickDisplayName(
        [
          fromHydrated?.displayName,
          fromHydrated?.username,
          fromDetails?.displayName,
          fromDetails?.username,
          conversation?.participantNames?.[pid],
        ],
        { fallback: null }
      );
      const photoURL =
        fromHydrated?.photoURL ||
        fromDetails?.photoURL ||
        fromDetails?.avatar ||
        conversation?.participantAvatars?.[pid] ||
        null;
      const username =
        fromHydrated?.username ||
        fromDetails?.username ||
        conversation?.participantUsernames?.[pid] ||
        '';
      return { displayName, photoURL, username };
    },
    [participantProfiles, conversation]
  );

  const mentionCandidates = useMemo(() => {
    return otherParticipants.map((pid) => {
      const resolved = resolveParticipantProfile(pid);
      return {
        uid: pid,
        username: String(resolved?.username || '').replace(/^@/, ''),
        displayName: resolved?.displayName || '',
      };
    }).filter((c) => Boolean(c.username));
  }, [otherParticipants, resolveParticipantProfile]);

  const title = useMemo(() => {
    if (conversation?.title) return conversation.title;
    if (conversation?.name) return conversation.name;
    if (otherParticipants.length === 1) {
      return resolveParticipantProfile(otherParticipants[0])?.displayName || 'Conversation';
    }
    return conversation?.type === 'group' || conversation?.participantCount > 2
      ? 'Group Chat'
      : 'Conversation';
  }, [conversation, otherParticipants, resolveParticipantProfile]);

  const headerAvatar = useMemo(() => {
    if (!conversation) return null;
    if (conversation.type === 'group' || conversation.type === 'channel') {
      return getSafeAvatarUrl(conversation.photoURL, title, conversation.id);
    }
    const peerId = otherParticipants[0];
    const peerPhoto = peerId ? resolveParticipantProfile(peerId)?.photoURL : null;
    return getSafeAvatarUrl(peerPhoto, title, peerId || conversation.id);
  }, [conversation, otherParticipants, title, resolveParticipantProfile]);

  const typingText = useMemo(() => {
    const names = Object.entries(typingUsers)
      .filter(([, v]) => v === true || v?.isTyping)
      .map(([id]) => resolveParticipantProfile(id)?.displayName || `user ${String(id).slice(0, 6)}`);
    if (names.length === 0) return null;
    return names.length === 1 ? `${names[0]} is typing...` : 'Several people are typing...';
  }, [typingUsers, resolveParticipantProfile]);

  // Live presence for a 1:1 chat, read from the scope-gated
  // `user_presence/{uid}` (N321). `presence` is the counterpart's
  // `{ isOnline, lastActive }` map entry, or null when unknown/denied.
  // Only meaningful when there is a single other participant, so a group
  // header keeps showing its member count.
  const peerUsername = useMemo(() => {
    if (otherParticipants.length !== 1) return '';
    const u = resolveParticipantProfile(otherParticipants[0])?.username || '';
    return String(u).replace(/^@/, '');
  }, [otherParticipants, resolveParticipantProfile]);

  const [presenceNow, setPresenceNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setPresenceNow(Date.now()), 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const presenceText = useMemo(() => {
    if (otherParticipants.length !== 1) return null;
    const p = presence;
    if (!p) return null;
    if (p.isOnline) return 'Online';
    const la = p.lastActive;
    if (la) {
      const when = la?.toDate ? la.toDate() : new Date(la);
      const msDiff = presenceNow - when.getTime();
      if (!Number.isFinite(msDiff) || msDiff < 0) return null;
      const mins = Math.floor(msDiff / 60000);
      if (mins < 1) return 'Last seen just now';
      if (mins < 60) return `Last seen ${mins}m ago`;
      const hours = Math.floor(mins / 60);
      if (hours < 24) return `Last seen ${hours}h ago`;
      const days = Math.floor(hours / 24);
      if (days === 1) return 'Last seen yesterday';
      if (days < 7) return `Last seen ${days}d ago`;
      return `Last seen ${when.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
    }
    return 'Offline';
  }, [presence, otherParticipants, presenceNow]);

  // Subscribe live to the 1:1 counterpart's `user_presence/{uid}` doc (scope-checked)
  // so "Online" and "Last seen" update in real time without fabricating access.
  useEffect(() => {
    let cancelled = false;
    let unsubPresence = () => {};
    const counterpart = otherParticipants.length === 1 ? otherParticipants[0] : null;
    setPresenceResolved(false);
    if (!counterpart) {
      setPresence(null);
      return () => { cancelled = true; };
    }
    (async () => {
      try {
        const { getSocialGraphService } = await import('../services/socialGraphService.js');
        const graph = getSocialGraphService();
        const map = await graph.getPresenceMap([counterpart], { force: true }).catch(() => new Map());
        if (cancelled) return;
        const initialVal = map instanceof Map ? (map.get(counterpart) || null) : null;
        setPresence(initialVal);
        setPresenceResolved(true);
        if (typeof graph.subscribeToPresence === 'function') {
          unsubPresence = graph.subscribeToPresence(counterpart, uid, (liveVal) => {
            if (cancelled) return;
            setPresence(liveVal);
            setPresenceResolved(true);
          });
        }
      } catch (err) {
        if (!cancelled) {
          setPresence(null);
          setPresenceResolved(true);
        }
        __log.warn('ChatScreen: counterpart presence read failed', err?.message);
      }
    })();
    return () => {
      cancelled = true;
      try { unsubPresence(); } catch (error) { logIgnored('src/screens/ChatScreen.jsx:1814')(error); /* noop */ }
    };
  }, [otherParticipants, uid]);

  // Hydrate 1:1 peer standing (level, rank, verified, active Vibe) for ecosystem integration
  useEffect(() => {
    let cancelled = false;
    const peerId = otherParticipants.length === 1 ? otherParticipants[0] : null;
    if (!peerId || !uid) {
      setPeerMeta(null);
      return () => { cancelled = true; };
    }
    (async () => {
      try {
        const [{ getUserProfile }, { getStoryService }] = await Promise.all([
          import('../services/userService.js'),
          import('../services/storyService.js'),
        ]);
        const storyService = getStoryService();
        const [profileRes, storiesRes] = await Promise.allSettled([
          typeof getUserProfile === 'function' ? getUserProfile(peerId) : Promise.resolve(null),
          typeof storyService.getStoriesFeed === 'function'
            ? storyService.getStoriesFeed(uid, { cacheFirst: true, limit: 12 })
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const p = profileRes.status === 'fulfilled' ? profileRes.value : null;
        const rawXp = p?.experience ?? p?.xp;
        const derivedLevel = rawXp != null
          ? getLevelInfo(rawXp).level
          : (typeof p?.level === 'number' && p.level > 0 ? p.level : null);
        const level = derivedLevel && derivedLevel > 1 ? derivedLevel : null;
        const rank = level ? getRankTitle(level) : null;
        const groups = storiesRes.status === 'fulfilled' ? (storiesRes.value?.groups || []) : [];
        const hasVibe = groups.some(
          (g) => g?.userId === peerId && Array.isArray(g.stories) && g.stories.length > 0
        );
        setPeerMeta({
          level,
          rank,
          verified: Boolean(p?.isVerified || p?.verified),
          bio: typeof p?.bio === 'string' ? p.bio : '',
          hasVibe,
        });
      } catch {
        if (!cancelled) setPeerMeta(null);
      }
    })();
    return () => { cancelled = true; };
  }, [otherParticipants, uid]);

  const directFallbackSubtitle = useMemo(() => {
    if (otherParticipants.length !== 1) return '';
    if (peerUsername) return `@${peerUsername}`;
    if (presenceResolved) return 'Direct message';
    return '';
  }, [otherParticipants.length, peerUsername, presenceResolved]);

  // Keep unified TopAppBar chat chrome synchronized with live thread metadata
  useEffect(() => {
    if (!conversationId) return undefined;
    const isDirect = conversation?.type === 'direct' || otherParticipants.length === 1;
    const peerId = otherParticipants.length === 1 ? otherParticipants[0] : null;
    const fallbackSubtitle = isDirect
      ? (routeIntent?.subtitle || directFallbackSubtitle || 'Direct message')
      : (routeIntent?.subtitle ||
        (otherParticipants.length > 0
          ? `${conversation?.participantCount || otherParticipants.length + 1} members`
          : ''));
    window.dispatchEvent(
      new CustomEvent('arvdoul:chat_header_state', {
        detail: {
          conversationId,
          title,
          avatar: headerAvatar,
          subtitle: typingText || presenceText || fallbackSubtitle,
          isTyping: Boolean(typingText),
          isOnline: Boolean(presence?.isOnline),
          isDirect,
          peerId,
          level: peerMeta?.level || null,
          rank: peerMeta?.rank || null,
          verified: Boolean(peerMeta?.verified),
          hasVibe: Boolean(peerMeta?.hasVibe),
        },
      })
    );
  }, [
    conversationId,
    conversation,
    otherParticipants,
    title,
    headerAvatar,
    typingText,
    presenceText,
    presence,
    directFallbackSubtitle,
    routeIntent?.subtitle,
    peerMeta,
  ]);

  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent('arvdoul:chat_header_state', { detail: null }));
  }, []);

  // Load this conversation's saved-message ids when the panel opens.
  const loadSavedState = useCallback(async () => {
    if (!uid) return;
    try {
      const svc = getMessagingService();
      const res = await svc.getSavedMessages(uid, { limit: 200 });
      if (res?.success) {
        const list = res.messages || [];
        setSavedMessages(list);
        const ids = {};
        list.forEach((m) => { if (m.conversationId === conversationId) ids[m.id] = true; });
        setSavedIds(ids);
      }
    } catch (err) {
      __log.warn('[Chat] saved messages load failed', err);
      toastError('Could not load your saved messages.');
    }
  }, [uid, conversationId]);

  // Conversation info panel: pinned messages, shared media, search
  const openInfoPanel = useCallback(async () => {
    setShowInfoPanel(true);
    loadSavedState();
    try {
      const svc = getMessagingService();
      const [pinnedRes, mediaRes] = await Promise.allSettled([
        svc.getPinnedMessages(conversationId),
        svc.getConversationMedia(conversationId, { limit: 30 }),
      ]);
      const pinnedIds = pinnedRes.status === 'fulfilled' ? pinnedRes.value?.pinnedMessageIds : [];
      const validIds = Array.isArray(pinnedIds) ? pinnedIds : [];
      setPinnedIds(validIds);
      const localMap = new Map((messagesRef.current || []).map((m) => [m.id, m]));
      const resolvedPins = await Promise.all(
        validIds.map(async (pid) => {
          if (localMap.has(pid)) return localMap.get(pid);
          try {
            const fetched = await svc._getMessage?.(conversationId, pid);
            if (fetched) return fetched;
          } catch (error) { logIgnored('src/screens/ChatScreen.jsx:1957')(error);
            /* noop */
          }
          return { id: pid };
        })
      );
      setPinnedMessages(resolvedPins);
      const mediaList = mediaRes.status === 'fulfilled' ? mediaRes.value?.media : [];
      setSharedMedia(Array.isArray(mediaList) ? mediaList : []);
      const failed = [];
      if (pinnedRes.status === 'rejected') failed.push('pinned messages');
      if (mediaRes.status === 'rejected') failed.push('shared media');
      if (failed.length) {
        // The panel still opens, but say which sections could not be loaded so
        // an empty section is not read as "there are none".
        __log.warn('[Chat] conversation info sections failed', { conversationId, failed });
        setInfoPanelError(`Could not load ${failed.join(' or ')}.`);
      } else {
        setInfoPanelError(null);
      }
    } catch (err) {
      __log.warn('[Chat] conversation info panel load failed', err);
      setInfoPanelError('Could not load conversation details.');
    }
  }, [conversationId, loadSavedState]);

  const loadDrawerSharedTab = useCallback(async (tab) => {
    if (!conversationId || !uid) return;
    if (!['files', 'links', 'shared'].includes(tab)) return;
    setLoadingSharedTab(true);
    try {
      const svc = getMessagingService();
      const res = await svc.getConversationSharedItems?.(conversationId, {
        category: tab,
        limit: 40,
        userId: uid,
      });
      const list = Array.isArray(res?.items) ? res.items : [];
      if (tab === 'files') setSharedFiles(list);
      else if (tab === 'links') setSharedLinks(list);
      else if (tab === 'shared') setSharedContentItems(list);
    } catch (error) { logIgnored('src/screens/ChatScreen.jsx:1998')(error);
      /* keep prior state cleanly */
    } finally {
      setLoadingSharedTab(false);
    }
  }, [conversationId, uid]);

  useEffect(() => {
    if (showInfoPanel && ['files', 'links', 'shared'].includes(infoTab)) {
      loadDrawerSharedTab(infoTab);
    }
  }, [showInfoPanel, infoTab, loadDrawerSharedTab]);

  const openInlineSearch = useCallback(() => {
    setShowInlineSearch(true);
    setTimeout(() => {
      inlineSearchInputRef.current?.focus?.();
      inlineSearchInputRef.current?.select?.();
    }, 30);
  }, []);

  useEffect(() => {
    const onChatAction = (e) => {
      const targetMatch = !e?.detail?.conversationId || e.detail.conversationId === conversationId;
      if (!targetMatch) return;
      if (e?.detail?.action === 'open_info') {
        openInfoPanel();
      } else if (e?.detail?.action === 'open_search') {
        openInlineSearch();
      }
    };
    window.addEventListener('arvdoul:chat_action', onChatAction);
    return () => window.removeEventListener('arvdoul:chat_action', onChatAction);
  }, [conversationId, openInfoPanel, openInlineSearch]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openInlineSearch();
      } else if (e.key === 'Escape' && showInlineSearch) {
        setShowInlineSearch(false);
        setInlineSearchQuery('');
        setInlineSearchIndex(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openInlineSearch, showInlineSearch]);

  const inlineSearchMatches = useMemo(() => {
    const needle = inlineSearchQuery.trim().toLowerCase();
    if (!needle) return [];
    const matched = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.isDeleted) continue;
      const hay = `${m.content || ''} ${m.pollQuestion || ''}`.toLowerCase();
      if (hay.includes(needle)) matched.push(m.id);
    }
    return matched;
  }, [messages, inlineSearchQuery]);

  const activeSearchMatchId = inlineSearchMatches.length > 0
    ? inlineSearchMatches[inlineSearchIndex % inlineSearchMatches.length]
    : null;

  useEffect(() => {
    setInlineSearchIndex(0);
  }, [inlineSearchQuery]);

  useEffect(() => {
    if (!showInlineSearch || !activeSearchMatchId) return;
    const el = document.getElementById(`msg-${activeSearchMatchId}`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [showInlineSearch, activeSearchMatchId]);

  const runSearch = useCallback(async () => {
    const q = searchQuery.trim();
    if (!q || searching) return;
    setSearching(true);
    try {
      const res = await getMessagingService().searchMessagesAlgolia(conversationId, q, { limit: 20, userId: uid });
      setSearchResults(res?.results || []);
      setSearchMeta({ truncated: Boolean(res?.truncated), scanned: res?.scanned ?? null, indexed: Boolean(res?.indexed) });
    } catch (err) {
      setSearchResults(null);
      setSearchMeta(null);
      toastError(err?.message || 'Search failed');
    } finally {
      setSearching(false);
    }
  }, [conversationId, searchQuery, searching, uid]);

  const loadOlderMessages = useCallback(async () => {
    if (!conversationId || !uid || loadingOlder) return;
    const oldest = messagesRef.current
      .filter((m) => !m._local)
      .sort((a, b) => (a.createdAt?.toDate?.() || new Date(a.createdAt)) - (b.createdAt?.toDate?.() || new Date(b.createdAt)))[0];
    if (!oldest) return;
    const startAfter = oldest.createdAt?.toDate ? oldest.createdAt.toDate().toISOString() : String(oldest.createdAt);
    setLoadingOlder(true);
    try {
      const svc = getMessagingService();
      const res = await svc.getMessages(conversationId, { cacheFirst: false, limit: 30, startAfter });
      if (res?.success === false) {
        throw new Error(res?.error || 'Could not load older messages');
      }
      if (res?.success && res.messages.length > 0) {
        // Preserve visual position: remember scroll height before inserting.
        const el = mainRef.current;
        const prevHeight = el ? el.scrollHeight : 0;
        let added = 0;
        setMessages((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          const older = res.messages.filter((m) => !existing.has(m.id));
          added = older.length;
          return [...older, ...prev];
        });
        // An inclusive cursor re-reads the boundary message; a page with nothing
        // new means the history is exhausted, so another click must not loop.
        setHasMoreOlder(Boolean(res.hasMore) && added > 0);
        requestAnimationFrame(() => {
          if (el) el.scrollTop = el.scrollHeight - prevHeight + el.scrollTop;
        });
      } else {
        setHasMoreOlder(false);
      }
    } catch (err) {
      toastError(err?.message || 'Could not load older messages');
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, uid, loadingOlder]);

  loadOlderRef.current = hasMoreOlder && !loadingOlder ? loadOlderMessages : null;

  // Report a message: opens a reason dialog, then submits through the
  // reportContent callable so it reaches the moderator queue (the old direct
  // write was denied by the rules and never surfaced anywhere).
  const submitReport = useCallback(async () => {
    if (!reportTarget || !uid) return;
    if (!reportReason) { toastError('Please select a reason.'); return; }
    setSubmittingReport(true);
    try {
      await getMessagingService().reportMessage(
        reportTarget.id,
        conversationId,
        uid,
        reportReason,
        reportDetails
      );
      toastSuccess('Report submitted. Thank you for helping keep Arvdoul safe.');
      setReportTarget(null);
      setReportReason('');
      setReportDetails('');
    } catch (err) {
      toastError(err?.message || 'Could not submit report.');
    } finally {
      setSubmittingReport(false);
    }
  }, [reportTarget, uid, conversationId, reportReason, reportDetails]);

  const toggleSaveMessage = useCallback(async (msg) => {
    if (!conversationId || !uid || !msg?.id) return;
    try {
      const svc = getMessagingService();
      if (savedIds[msg.id]) {
        await svc.unsaveMessage(msg.id, uid);
        setSavedIds((p) => { const n = { ...p }; delete n[msg.id]; return n; });
        toastSuccess?.('Removed from saved');
      } else {
        await svc.saveMessage(conversationId, msg.id, uid);
        setSavedIds((p) => ({ ...p, [msg.id]: true }));
      }
      // Refresh the saved list in the panel.
      const res = await svc.getSavedMessages(uid, { limit: 50 });
      if (res?.success) setSavedMessages(res.messages || []);
    } catch (err) {
      toastError(err?.message || 'Could not update saved messages');
    }
  }, [conversationId, uid, savedIds]);

  // A message's sender label is the real participant name, else the uid prefix —
  // never a generic 'User'. `senderName` on the doc may itself be null (we no
  // longer write a fabricated one), so fall through to the uid.
  const resolveSenderLabel = useCallback((msg, isOwn) => {
    if (isOwn) return 'You';
    const profile = resolveParticipantProfile(msg.senderId);
    const resolved = pickDisplayName(
      [profile?.displayName, msg.senderName],
      { fallback: null },
    );
    if (resolved) return resolved;
    return msg.senderId ? `user ${String(msg.senderId).slice(0, 6)}` : '—';
  }, [resolveParticipantProfile]);

  // Reply / Edit / Forward / Pin handlers. MessageBubble renders these menu
  // actions unconditionally, so a missing handler was a control that did
  // nothing when tapped.
  const handleReply = useCallback((msg) => {
    setEditingMessage(null);
    setReplyTo({
      id: msg.id,
      senderId: msg.senderId,
      senderName: resolveSenderLabel(msg, msg.senderId === uid),
      content: msg.content || '',
    });
  }, [uid, resolveSenderLabel]);

  const handleEdit = useCallback((msg) => {
    setReplyTo(null);
    setEditingMessage(msg);
  }, []);

  const handleOpenHistory = useCallback(async (msg) => {
    if (!msg?.id || !conversationId) return;
    setHistoryModal({ message: msg, entries: [], loading: true, error: null });
    try {
      const res = await getMessagingService().getMessageHistory?.(conversationId, msg.id);
      setHistoryModal({
        message: msg,
        entries: Array.isArray(res?.history) ? res.history : [],
        loading: false,
        error: res?.success === false ? res.error || 'Could not load edit history' : null,
      });
    } catch (err) {
      setHistoryModal({
        message: msg,
        entries: [],
        loading: false,
        error: err?.message || 'Could not load edit history',
      });
    }
  }, [conversationId]);

  const handleConfirmDelete = useCallback(async (forEveryone) => {
    if (!deleteTarget?.id || !conversationId || !uid || deletingMessage) return;
    setDeletingMessage(true);
    try {
      const res = await getMessagingService().deleteMessage?.(
        deleteTarget.id,
        conversationId,
        uid,
        Boolean(forEveryone)
      );
      if (res?.success === false) {
        throw new Error(res.error || 'Could not delete the message.');
      }
      if (forEveryone) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === deleteTarget.id
              ? { ...m, isDeleted: true, content: 'This message was deleted', media: null }
              : m
          )
        );
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      }
      setDeleteTarget(null);
      toastSuccess(forEveryone ? 'Deleted for everyone' : 'Deleted for you');
    } catch (err) {
      toastError(err?.message || 'Could not delete the message.');
    } finally {
      setDeletingMessage(false);
    }
  }, [deleteTarget, conversationId, uid, deletingMessage]);

  const isConversationMuted = Boolean(conversation?.mutedBy?.includes(uid));
  const isConversationPinned = Boolean(conversation?.pinnedBy?.includes(uid));
  const isConversationArchived = Boolean(conversation?.archivedBy?.includes(uid));

  const handleToggleConvPin = useCallback(async () => {
    if (!conversationId || !uid) return;
    try {
      const svc = getMessagingService();
      if (isConversationPinned) await svc.unpinConversation(conversationId, uid);
      else await svc.pinConversation(conversationId, uid);
      setConversation((c) => {
        if (!c) return c;
        const next = isConversationPinned
          ? (c.pinnedBy || []).filter((id) => id !== uid)
          : [...new Set([...(c.pinnedBy || []), uid])];
        return { ...c, pinnedBy: next };
      });
      toastSuccess(isConversationPinned ? 'Conversation unpinned' : 'Conversation pinned');
    } catch (err) {
      toastError(err?.message || 'Could not update pin');
    }
  }, [conversationId, uid, isConversationPinned]);

  const handleToggleConvMute = useCallback(async () => {
    if (!conversationId || !uid) return;
    try {
      const svc = getMessagingService();
      if (isConversationMuted) await svc.unmuteConversation(conversationId, uid);
      else await svc.muteConversation(conversationId, uid);
      setConversation((c) => {
        if (!c) return c;
        const next = isConversationMuted
          ? (c.mutedBy || []).filter((id) => id !== uid)
          : [...new Set([...(c.mutedBy || []), uid])];
        return { ...c, mutedBy: next };
      });
      toastSuccess(isConversationMuted ? 'Notifications unmuted' : 'Notifications muted');
    } catch (err) {
      toastError(err?.message || 'Could not update mute setting');
    }
  }, [conversationId, uid, isConversationMuted]);

  const handleToggleConvArchive = useCallback(async () => {
    if (!conversationId || !uid) return;
    try {
      const svc = getMessagingService();
      if (isConversationArchived) await svc.unarchiveConversation(conversationId, uid);
      else await svc.archiveConversation(conversationId, uid);
      setConversation((c) => {
        if (!c) return c;
        const next = isConversationArchived
          ? (c.archivedBy || []).filter((id) => id !== uid)
          : [...new Set([...(c.archivedBy || []), uid])];
        return { ...c, archivedBy: next };
      });
      toastSuccess(isConversationArchived ? 'Moved to inbox' : 'Conversation archived');
    } catch (err) {
      toastError(err?.message || 'Could not update archive status');
    }
  }, [conversationId, uid, isConversationArchived]);

  const handleBlockPeer = useCallback(async () => {
    if (!uid || otherParticipants.length !== 1) return;
    const peerId = otherParticipants[0];
    try {
      const { getUserService } = await import('../services/userService.js');
      await getUserService().blockUser(uid, peerId);
      setShowInfoPanel(false);
      toastSuccess('User blocked');
      navigate('/messages');
    } catch (err) {
      toastError(err?.message || 'Could not block user');
    }
  }, [uid, otherParticipants, navigate]);

  const openForwardPicker = useCallback(async (msg) => {
    setForwardTarget(msg);
    setForwardConversations([]);
    try {
      const res = await getMessagingService().getUserConversations(uid, { limit: 50 });
      setForwardConversations(
        (res?.conversations || []).filter((c) => c.id !== conversationId && !c.isAd && c.type !== 'ad')
      );
    } catch (err) {
      toastError('Could not load your conversations.');
    }
  }, [uid, conversationId]);

  const handleForwardTo = useCallback(async (targetConversationId) => {
    if (!forwardTarget || forwarding) return;
    setForwarding(true);
    try {
      if (Array.isArray(forwardTarget)) {
        for (const item of forwardTarget) {
          await getMessagingService().forwardMessage(conversationId, item.id, targetConversationId, uid);
        }
        toastSuccess(forwardTarget.length > 1 ? `${forwardTarget.length} messages forwarded` : 'Message forwarded');
        setSelectionMode(false);
        setSelectedIds({});
      } else {
        await getMessagingService().forwardMessage(conversationId, forwardTarget.id, targetConversationId, uid);
        toastSuccess('Message forwarded');
      }
      setForwardTarget(null);
    } catch (err) {
      toastError(err?.message || 'Could not forward the message.');
    } finally {
      setForwarding(false);
    }
  }, [forwardTarget, forwarding, conversationId, uid]);

  const handleTogglePin = useCallback(async (msg) => {
    try {
      const svc = getMessagingService();
      if (pinnedIds.includes(msg.id)) {
        await svc.unpinMessage(conversationId, msg.id, uid);
        setPinnedIds((p) => p.filter((id) => id !== msg.id));
        setPinnedMessages((p) => p.filter((item) => (typeof item === 'string' ? item : item.id) !== msg.id));
        toastSuccess('Message unpinned');
      } else {
        await svc.pinMessage(conversationId, msg.id, uid);
        setPinnedIds((p) => [...p, msg.id]);
        setPinnedMessages((p) => [...p, msg]);
        toastSuccess('Message pinned');
      }
    } catch (err) {
      toastError(err?.message || 'Could not update the pin.');
    }
  }, [conversationId, uid, pinnedIds]);

  const jumpToMessage = useCallback(async (messageId) => {
    if (!messageId) return;
    setShowInfoPanel(false);
    const tryScroll = () => {
      const el = document.getElementById(`msg-${messageId}`);
      if (!el) return false;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-[var(--arv-focus-ring)]', 'rounded-xl');
      setTimeout(() => el.classList.remove('ring-2', 'ring-[var(--arv-focus-ring)]', 'rounded-xl'), 2500);
      return true;
    };
    await new Promise((r) => setTimeout(r, 80));
    if (tryScroll()) return;

    // Fetch up to 4 older pages sequentially until message is in DOM or history is exhausted
    try {
      const svc = getMessagingService();
      let cursorList = messagesRef.current.filter((m) => !m._local);
      for (let page = 0; page < 4; page += 1) {
        const oldest = [...cursorList].sort(
          (a, b) => (a.createdAt?.toDate?.() || new Date(a.createdAt)) - (b.createdAt?.toDate?.() || new Date(b.createdAt))
        )[0];
        if (!oldest) break;
        const startAfter = oldest.createdAt?.toDate ? oldest.createdAt.toDate().toISOString() : String(oldest.createdAt);
        const res = await svc.getMessages(conversationId, { cacheFirst: false, limit: 40, startAfter });
        if (!res?.success || !Array.isArray(res.messages) || res.messages.length === 0) {
          setHasMoreOlder(false);
          break;
        }
        let added = 0;
        setMessages((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          const older = res.messages.filter((m) => !existing.has(m.id));
          added = older.length;
          return [...older, ...prev];
        });
        cursorList = [...res.messages, ...cursorList];
        setHasMoreOlder(Boolean(res.hasMore) && added > 0);
        if (res.messages.some((m) => m.id === messageId)) {
          await new Promise((r) => setTimeout(r, 120));
          if (tryScroll()) return;
        }
        if (!res.hasMore || added === 0) break;
      }
    } catch (e) {
      __log.warn('Message jump page search failed', e?.message);
    }
    if (!tryScroll()) {
      toastError('Message not found in loaded history — try searching.');
    }
  }, [conversationId]);

  // Auto-jump to ?highlight=<messageId> when arriving from global inbox search
  useEffect(() => {
    const params = new URLSearchParams(location.search || '');
    const highlightId = params.get('highlight');
    if (!highlightId || !conversationId || loading || messages.length === 0) return;
    const key = `${conversationId}:${highlightId}`;
    if (highlightConsumedRef.current === key) return;
    highlightConsumedRef.current = key;
    jumpToMessage(highlightId);
  }, [location.search, conversationId, loading, messages.length, jumpToMessage]);

  const toggleSelectMessage = useCallback((msg) => {
    if (!msg?.id) return;
    setSelectedIds((prev) => {
      const next = { ...prev };
      if (next[msg.id]) delete next[msg.id];
      else next[msg.id] = true;
      return next;
    });
  }, []);

  const enterSelectionMode = useCallback((msg) => {
    setSelectionMode(true);
    if (msg?.id) setSelectedIds({ [msg.id]: true });
  }, []);

  const selectedMessagesList = useMemo(
    () => messages.filter((m) => Boolean(selectedIds[m.id])),
    [messages, selectedIds]
  );

  const handleBulkCopy = useCallback(async () => {
    const text = selectedMessagesList
      .map((m) => m.content || m.pollQuestion || m.media?.name || '')
      .filter(Boolean)
      .join('\n');
    if (!text) return;
    try {
      await copyToClipboard(text);
      toastSuccess('Copied selected messages');
      setSelectionMode(false);
      setSelectedIds({});
    } catch {
      toastError('Could not copy to clipboard');
    }
  }, [selectedMessagesList]);

  const handleBulkForward = useCallback(async () => {
    if (selectedMessagesList.length === 0) return;
    setForwardTarget(selectedMessagesList);
    setForwardConversations([]);
    try {
      const res = await getMessagingService().getUserConversations(uid, { limit: 50 });
      setForwardConversations(
        (res?.conversations || []).filter((c) => c.id !== conversationId && !c.isAd && c.type !== 'ad')
      );
    } catch {
      toastError('Could not load your conversations.');
    }
  }, [selectedMessagesList, uid, conversationId]);

  const handleBulkDelete = useCallback(async () => {
    if (selectedMessagesList.length === 0 || !conversationId || !uid) return;
    const svc = getMessagingService();
    const deletable = selectedMessagesList.filter((m) => !m._local);
    try {
      await Promise.allSettled(deletable.map((m) => svc.deleteMessage?.(m.id, conversationId, uid, false)));
      const deletedSet = new Set(selectedMessagesList.map((m) => m.id));
      setMessages((prev) => prev.filter((m) => !deletedSet.has(m.id)));
      toastSuccess(`Deleted ${selectedMessagesList.length} message${selectedMessagesList.length > 1 ? 's' : ''} for you`);
      setSelectionMode(false);
      setSelectedIds({});
    } catch {
      toastError('Could not delete selected messages');
    }
  }, [selectedMessagesList, conversationId, uid]);

  // Unified visual gallery across thread messages + shared media
  const galleryMedia = useMemo(() => {
    const seen = new Set();
    const list = [];
    const pushItem = (m) => {
      if (!m?.id || seen.has(m.id)) return;
      if (m.type === 'view_once' || m.isDeleted) return;
      const url = m.media?.url || m.media?.downloadUrl;
      if (!url) return;
      const isImg = m.type === 'image' || m.type === 'gif' || m.media?.mimeType?.startsWith('image/');
      const isVid = m.type === 'video' || m.media?.mimeType?.startsWith('video/');
      if (!isImg && !isVid) return;
      seen.add(m.id);
      list.push({ id: m.id, url, isVideo: isVid, caption: m.content || '', senderName: resolveSenderLabel(m, m.senderId === uid), createdAt: m.createdAt });
    };
    messages.forEach(pushItem);
    sharedMedia.forEach(pushItem);
    return list;
  }, [messages, sharedMedia, resolveSenderLabel, uid]);

  const lightboxIndex = useMemo(
    () => (lightboxMediaId ? galleryMedia.findIndex((g) => g.id === lightboxMediaId) : -1),
    [galleryMedia, lightboxMediaId]
  );
  const lightboxDialog = useDialogA11y({ open: lightboxIndex >= 0, onClose: () => setLightboxMediaId(null) });

  useEffect(() => {
    if (lightboxIndex < 0) return undefined;
    const onKey = (e) => {
      if (e.key === 'ArrowRight' && lightboxIndex < galleryMedia.length - 1) {
        setLightboxMediaId(galleryMedia[lightboxIndex + 1].id);
      } else if (e.key === 'ArrowLeft' && lightboxIndex > 0) {
        setLightboxMediaId(galleryMedia[lightboxIndex - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIndex, galleryMedia]);

  const disappearingLabel = useMemo(() => {
    const sec = Number(conversation?.disappearAfter || 0);
    if (!conversation?.ephemeral || !sec) return null;
    if (sec >= 2592000) return `${Math.round(sec / 86400)}d`;
    if (sec >= 86400) return `${Math.round(sec / 86400)}d`;
    if (sec >= 3600) return `${Math.round(sec / 3600)}h`;
    if (sec >= 60) return `${Math.round(sec / 60)}m`;
    return `${sec}s`;
  }, [conversation?.ephemeral, conversation?.disappearAfter]);

  // Derived render items: date separators, sender grouping (spec §49),
  // unread divider (spec §50)
  const renderItems = useMemo(() => {
    const items = [];
    let lastDateKey = null;
    let lastSender = null;
    let lastTime = null;
    const lastReadAtMs = conversation?.lastRead?.[uid] ? toEpochMs(conversation.lastRead[uid]) : 0;
    let insertedUnreadDivider = false;

    messages.forEach((msg) => {
      const tsMs = toEpochMs(msg.createdAt);
      const ts = tsMs > 0 ? new Date(tsMs) : null;
      const dateKey = ts ? format(ts, 'yyyy-MM-dd') : null;

      // Date separator on day change.
      if (dateKey && dateKey !== lastDateKey) {
        items.push({ kind: 'date', date: dateKey, label: isSameDay(ts, new Date()) ? 'Today' : format(ts, 'MMM d, yyyy') });
        lastDateKey = dateKey;
        lastSender = null;
        lastTime = null;
      }

      // Unread divider: first incoming message after the user's last read.
      if (!insertedUnreadDivider && lastReadAtMs > 0 && !msg._local && !msg.isDeleted && msg.senderId !== uid) {
        if (tsMs > lastReadAtMs) {
          items.push({ kind: 'unread' });
          insertedUnreadDivider = true;
        }
      }

      // Grouping: same sender within 5 minutes = one visual group.
      const groupStart = !(msg.senderId === lastSender && lastTime && ts && (ts - lastTime) < 5 * 60 * 1000);
      items.push({ kind: 'message', message: msg, groupStart, groupEnd: true });
      lastSender = msg.senderId;
      lastTime = ts;
    });

    for (let i = 0; i < items.length; i++) {
      if (items[i].kind !== 'message') continue;
      const next = items[i + 1];
      items[i].groupEnd = !next || next.kind !== 'message' || Boolean(next.groupStart);
    }

    return items;
  }, [messages, conversation, uid]);

  // A group chat has no single "peer" watermark: the max over the map reported a
  // message as read when ONE member had read it. Groups use per-message counts
  // (`resolveGroupReceipts`); the scalar path below is direct-only.
  const isDirectConversation = (conversation?.type || 'direct') === 'direct';

  const groupReceiptsByMessageId = useMemo(() => {
    if (isDirectConversation || !uid || !Array.isArray(conversation?.participants)) return null;
    const lastOwn = [...messages].reverse().find(
      (m) => m && !m.isDeleted && (m.senderId === uid || m.isOwn)
    );
    if (!lastOwn?.id) return null;
    return {
      [lastOwn.id]: resolveGroupReceipts(lastOwn, {
        lastRead: conversation.lastRead,
        lastDelivered: conversation.lastDelivered,
        senderId: uid,
        participants: conversation.participants,
      }),
    };
  }, [isDirectConversation, uid, messages, conversation?.participants, conversation?.lastRead, conversation?.lastDelivered]);

  const peerLastReadAt = useMemo(() => {
    if (!isDirectConversation || !conversation?.lastRead || !uid) return null;
    let latest = null;
    for (const [participantId, ts] of Object.entries(conversation.lastRead)) {
      if (participantId === uid || !ts) continue;
      const ms = toEpochMs(ts);
      if (ms > 0 && (!latest || ms > latest)) latest = ms;
    }
    return latest;
  }, [isDirectConversation, conversation?.lastRead, uid]);

  const peerLastDeliveredAt = useMemo(() => {
    if (!isDirectConversation || !conversation?.lastDelivered || !uid) return null;
    let latest = null;
    for (const [participantId, ts] of Object.entries(conversation.lastDelivered)) {
      if (participantId === uid || !ts) continue;
      const ms = toEpochMs(ts);
      if (ms > 0 && (!latest || ms > latest)) latest = ms;
    }
    return latest;
  }, [isDirectConversation, conversation?.lastDelivered, uid]);

  const deletedMessageIds = useMemo(() => {
    const set = new Set();
    for (const m of messages) {
      if (m?.isDeleted) set.add(m.id);
    }
    return set;
  }, [messages]);

  const isGroupModeratorOrAdmin = useMemo(() => {
    if (!conversation || !uid) return false;
    return Boolean(
      conversation.admins?.includes(uid) ||
      conversation.moderators?.includes(uid) ||
      conversation.ownerId === uid ||
      conversation.createdBy === uid ||
      ['owner', 'admin', 'moderator'].includes(conversation.roles?.[uid])
    );
  }, [conversation, uid]);

  const canInviteMembers = useMemo(() => {
    if (!conversation || conversation.type !== 'group' || !uid) return false;
    const isAdmin = Boolean(
      conversation.admins?.includes(uid) ||
      conversation.ownerId === uid ||
      conversation.createdBy === uid ||
      ['owner', 'admin'].includes(conversation.roles?.[uid])
    );
    if (isAdmin) return true;
    const policy = conversation.settings?.whoCanInvite === 'all'
      ? 'everyone'
      : (conversation.settings?.whoCanInvite || 'moderators');
    if (policy === 'everyone') return Boolean(conversation.participants?.includes(uid));
    if (policy === 'moderators') return isGroupModeratorOrAdmin;
    return false;
  }, [conversation, uid, isGroupModeratorOrAdmin]);

  const handleExportChat = useCallback(async () => {
    if (!conversationId || !uid || exportingChat) return;
    setExportingChat(true);
    try {
      const res = await getMessagingService().exportConversationText(conversationId, uid, {
        messages: messagesRef.current,
      });
      toastSuccess(`Exported ${res.messageCount} messages (${res.filename})`);
    } catch (err) {
      toastError(err?.message || 'Could not export conversation transcript');
    } finally {
      setExportingChat(false);
    }
  }, [conversationId, uid, exportingChat]);

  const activePinnedId = pinnedIds.length > 0 ? pinnedIds[pinnedBannerIndex % pinnedIds.length] : null;
  const activePinnedMsg = useMemo(() => {
    if (!activePinnedId) return null;
    const fromPins = pinnedMessages.find((p) => (typeof p === 'string' ? p : p?.id) === activePinnedId);
    if (fromPins && typeof fromPins === 'object' && (fromPins.content || fromPins.type)) return fromPins;
    return messages.find((m) => m.id === activePinnedId) || null;
  }, [activePinnedId, pinnedMessages, messages]);

  const handleDragEnter = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes?.('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  }, []);

  const handleDragOver = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes?.('Files')) return;
    e.preventDefault();
  }, []);

  const handleDragLeave = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes?.('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) setDroppedFiles(files);
  }, []);

  // States
  if (loading && !conversation) {
    return (
      <div className={cn('min-h-[100dvh] w-full pb-24', 'arv-page')}>
        <ChatSkeleton isDark={isDark} />
      </div>
    );
  }

  if (loadError && !conversation) {
    return (
      <div className={cn('min-h-[100dvh] w-full pb-24', 'arv-page')}>
        <div className="max-w-4xl mx-auto px-4 pt-6">
          <ErrorState title="Could not open conversation" message={loadError} onRetry={() => { setLoadError(null); setLoading(true); loadMessages().finally(() => setLoading(false)); }} />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={chatContainerRef}
      data-material-tier={tier}
      className={cn('relative flex flex-col flex-1 min-h-0 h-[var(--chat-vvh,100%)] max-h-[var(--chat-vvh,100%)] w-full', 'arv-page')}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="relative flex flex-col flex-1 min-h-0 w-full overflow-hidden">
      {/* Full-bleed conversation theme / device-uploaded wallpaper backdrop */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
        {customWallpaper?.imageUrl ? (
          <>
            <div
              className="absolute inset-0 bg-cover bg-center transition-all duration-300"
              style={{
                backgroundImage: `url("${customWallpaper.imageUrl.replace(/"/g, '\\"')}")`,
                ...(themeConfig.blurPx > 0
                  ? {
                      filter: `blur(${themeConfig.blurPx}px)`,
                      transform: 'scale(1.06)',
                    }
                  : {}),
              }}
            />
            <div
              className="absolute inset-0 transition-colors duration-200"
              style={{
                backgroundColor: isDark
                  ? `rgba(3, 7, 27, ${themeConfig.dimOpacity})`
                  : `rgba(246, 248, 252, ${themeConfig.dimOpacity})`,
              }}
            />
          </>
        ) : themeSurfaceImage ? (
          <div
            className="absolute inset-0 transition-all duration-300"
            style={{ backgroundImage: themeSurfaceImage }}
          />
        ) : null}
      </div>

      {/* Standalone Header — omitted when unified TopAppBar manages chat top chrome */}
      {!hasTopAppBar && (
      <header className={cn(
        'sticky top-0 z-20 border-b',
        (blurEnabled || hasActiveBackdrop) ? 'backdrop-blur' : '',
        hasActiveBackdrop
          ? (isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_68%,transparent)] border-white/[0.12]' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_78%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_75%,transparent)]')
          : isDark
            ? (blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/[0.08]' : 'bg-arv-canvas border-white/[0.08]')
            : (blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]' : 'bg-arv-canvas border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]')
      )}>
        <div className="max-w-4xl mx-auto px-3 sm:px-4 h-16 flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate('/messages')}
            aria-label="Back to conversations"
            className={cn('lg:hidden min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>

          {headerAvatar && (
            <button
              type="button"
              onClick={() => {
                if (peerMeta?.hasVibe && otherParticipants.length === 1) {
                  navigate('/vibes', { state: { vibeUserId: otherParticipants[0] } });
                } else if (otherParticipants.length === 1) {
                  navigate(`/profile/${otherParticipants[0]}`);
                } else {
                  openInfoPanel();
                }
              }}
              aria-label={
                peerMeta?.hasVibe && otherParticipants.length === 1
                  ? `View ${title}'s Vibe`
                  : otherParticipants.length === 1
                    ? `Open ${title}'s profile`
                    : 'Open conversation details'
              }
              className={cn('relative shrink-0 rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', peerMeta?.hasVibe && 'p-[2px]')}
              style={peerMeta?.hasVibe ? { background: BRAND_GRADIENT } : undefined}
            >
              <LazyImage
                src={headerAvatar}
                alt={title}
                className="w-10 h-10 rounded-full object-cover shrink-0 border border-white/10"
              />
              {otherParticipants.length === 1 && presence?.isOnline && (
                <span
                  aria-label="Online"
                  className={cn(
                    'absolute bottom-0 right-0 w-3 h-3 rounded-full bg-[var(--arv-success)] border-2',
                    'border-[var(--arv-canvas)]'
                  )}
                />
              )}
            </button>
          )}

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1 min-w-0">
              <h1 className="font-bold text-sm sm:text-base truncate leading-tight">{title}</h1>
              {peerMeta?.verified && (
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
              )}
              {peerMeta?.level && (
                <span className="text-[11px] font-semibold text-[var(--arv-brand-violet)] tabular-nums shrink-0">
                  · Lv.{peerMeta.level}
                </span>
              )}
            </div>
            <p
              className={cn(
                'text-xs truncate',
                typingText
                  ? 'text-[var(--arv-brand-violet)] font-medium'
                  : presence?.isOnline
                    ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)] font-medium'
                    : isDark
                      ? 'text-arv-ink-muted'
                      : 'text-arv-ink-secondary'
              )}
            >
              {typingText ||
                presenceText ||
                routeIntent?.subtitle ||
                (otherParticipants.length === 1
                  ? (directFallbackSubtitle || 'Direct message')
                  : otherParticipants.length > 1
                    ? `${conversation?.participantCount || otherParticipants.length + 1} members`
                    : '')}
            </p>
          </div>
          {conversation?.participantCount > 2 && <Users className="w-4 h-4 opacity-60 shrink-0" aria-hidden="true" />}
          {conversationId && otherParticipants.length === 1 && (
            <>
              <button
                type="button"
                onClick={() => navigate(`/call/${conversationId}?type=audio`)}
                aria-label="Start voice call"
                className={cn('min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <Phone className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => navigate(`/call/${conversationId}?type=video`)}
                aria-label="Start video call"
                className={cn('min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <Video className="w-4 h-4" aria-hidden="true" />
              </button>
              {otherParticipants.length === 1 && (
                <button
                  type="button"
                  onClick={() => navigate(`/gift/${otherParticipants[0]}`)}
                  aria-label="Send gift"
                  className={cn('min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]')}
                >
                  <Gift className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => (showInlineSearch ? setShowInlineSearch(false) : openInlineSearch())}
            aria-label="Search messages in conversation"
            className={cn(
              'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              showInlineSearch
                ? 'bg-arvdoul-purple/20 text-[var(--arv-brand-violet)]'
                : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink'
            )}
          >
            <Search className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={openInfoPanel}
            aria-label="Conversation info"
            className={cn('min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
          >
            <Info className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
      </header>
      )}

      {/* Inline In-Thread Search Bar (Ctrl/Cmd+F or Search button) */}
      {showInlineSearch && (
        <div
          className={cn(
            'relative z-10 border-b px-3 sm:px-5 py-2 flex items-center gap-2 max-w-4xl w-full mx-auto shrink-0',
            (blurEnabled || hasActiveBackdrop) ? 'backdrop-blur' : '',
            'bg-arv-surface-raised border-arv-line'
          )}
        >
          <Search className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
          <input
            ref={inlineSearchInputRef}
            type="text"
            value={inlineSearchQuery}
            onChange={(e) => setInlineSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && inlineSearchMatches.length > 0) {
                e.preventDefault();
                setInlineSearchIndex((idx) => (idx + 1) % inlineSearchMatches.length);
              }
            }}
            placeholder="Find in conversation…"
            aria-label="Find in conversation"
            className={cn(
              'flex-1 min-w-0 bg-transparent text-xs sm:text-sm outline-none placeholder:opacity-60',
              'text-arv-ink'
            )}
          />
          {inlineSearchQuery.trim() && (
            <span className="text-[11px] font-semibold tabular-nums opacity-70 shrink-0">
              {inlineSearchMatches.length > 0
                ? `${(inlineSearchIndex % inlineSearchMatches.length) + 1} / ${inlineSearchMatches.length}`
                : '0 matches'}
            </span>
          )}
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={inlineSearchMatches.length === 0}
              onClick={() => setInlineSearchIndex((idx) => (idx + 1) % inlineSearchMatches.length)}
              aria-label="Older matching message"
              className={cn(
                'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              )}
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={inlineSearchMatches.length === 0}
              onClick={() => setInlineSearchIndex((idx) => (idx - 1 + inlineSearchMatches.length) % inlineSearchMatches.length)}
              aria-label="Newer matching message"
              className={cn(
                'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'hover:bg-[var(--arv-surface-hover)] text-arv-ink'
              )}
            >
              <ChevronDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchQuery(inlineSearchQuery);
                setInfoTab('search');
                openInfoPanel();
              }}
              className={cn(
                'min-h-[44px] px-3 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] dark:text-[var(--arv-brand-soft-violet)]'
              )}
            >
              History
            </button>
            <button
              type="button"
              onClick={() => {
                setShowInlineSearch(false);
                setInlineSearchQuery('');
                setInlineSearchIndex(0);
              }}
              aria-label="Close message search"
              className={cn(
                'min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
              )}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Pinned Message Strip */}
      {activePinnedId && (
        <div
          className={cn(
            'relative z-10 border-b px-3 sm:px-5 py-2 flex items-center justify-between gap-2 max-w-4xl w-full mx-auto shrink-0',
            (blurEnabled || hasActiveBackdrop) ? 'backdrop-blur' : '',
            'bg-arv-surface-raised border-arv-line'
          )}
        >
          <button
            type="button"
            onClick={() => jumpToMessage(activePinnedId)}
            className="flex items-center gap-2.5 min-w-0 flex-1 text-left py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-xl"
          >
            <Pin className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] rotate-45 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-bold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] truncate">
                Pinned{pinnedIds.length > 1 ? ` (${(pinnedBannerIndex % pinnedIds.length) + 1}/${pinnedIds.length})` : ''}
              </p>
              <p className={cn('text-xs truncate', 'text-arv-ink-secondary')}>
                {activePinnedMsg?.content || (activePinnedMsg?.type ? `(${activePinnedMsg.type} message)` : 'Jump to pinned message')}
              </p>
            </div>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {pinnedIds.length > 1 && (
              <button
                type="button"
                onClick={() => setPinnedBannerIndex((i) => (i + 1) % pinnedIds.length)}
                className={cn(
                  'min-h-[44px] px-3 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                )}
              >
                Next
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setInfoTab('pinned');
                openInfoPanel();
              }}
              aria-label="View all pinned messages"
              className={cn(
                'min-h-[44px] px-3 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] dark:text-[var(--arv-brand-soft-violet)]'
              )}
            >
              All
            </button>
          </div>
        </div>
      )}

      {/* Disappearing Messages Timer Indicator */}
      {disappearingLabel && (
        <div
          className={cn(
            'relative z-10 border-b px-3 sm:px-5 py-1.5 flex items-center justify-between gap-2 max-w-4xl w-full mx-auto text-[11px]',
            hasActiveBackdrop && 'backdrop-blur',
            'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
          )}
        >
          <span className="inline-flex items-center gap-1.5 font-medium truncate">
            <Timer className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
            <span>Disappearing messages: {disappearingLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => navigate(`/messages/${conversationId}/settings`)}
            className="min-h-[44px] inline-flex items-center px-2 -my-1.5 rounded-lg text-xs font-semibold underline-offset-2 hover:underline shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            Settings
          </button>
        </div>
      )}

      {/* Connection Recovery Banner */}
      {(streamState === 'reconnecting' || streamState === 'error' || streamState === 'offline') && (
        <div
          role="status"
          className={cn(
            'relative z-10 border-b px-3 sm:px-5 py-2 flex items-center justify-between gap-2 max-w-4xl w-full mx-auto text-xs',
            hasActiveBackdrop && 'backdrop-blur',
            streamState === 'error'
              ? 'bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]'
              : 'bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)]'
          )}
        >
          <span className="truncate font-medium">
            {streamState === 'offline'
              ? 'You are offline. Outgoing messages will queue automatically.'
              : streamState === 'reconnecting'
                ? 'Reconnecting live message stream...'
                : (streamError || 'Connection interrupted. Messages may be delayed.')}
          </span>
          {streamState !== 'offline' && (
            <button
              type="button"
              onClick={() => {
                setStreamState('connecting');
                setStreamError(null);
                setStreamNonce((n) => n + 1);
              }}
              className={cn(
                'shrink-0 min-h-[44px] px-3.5 rounded-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-arv-surface-raised hover:bg-[var(--arv-surface-hover)] text-arv-ink border border-arv-line'
              )}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Messages */}
      <main
        ref={mainRef}
        onScroll={handleScroll}
        className="relative z-10 flex-1 overflow-y-auto px-3 sm:px-5 py-4 overscroll-contain max-w-4xl w-full mx-auto bg-transparent"
        aria-live="polite"
      >
        {loading && messages.length === 0 && (
          conversation ? (
            <div className="space-y-4 py-4 animate-pulse" aria-busy="true" aria-label="Opening conversation">
              <div className={cn(
                'mx-auto max-w-xs rounded-3xl border px-5 py-4 text-center backdrop-blur',
                'bg-arv-surface-raised border-arv-line shadow-sm'
              )}>
                <div className="w-12 h-12 mx-auto rounded-full p-[2px] mb-2.5" style={{ background: BRAND_GRADIENT }}>
                  {headerAvatar ? (
                    <LazyImage src={headerAvatar} alt={title} className="w-full h-full rounded-full object-cover" />
                  ) : (
                    <div className="w-full h-full rounded-full flex items-center justify-center text-sm font-bold bg-arv-surface-inset text-arv-ink">
                      {(title || 'C').charAt(0).toUpperCase()}
                    </div>
                  )}
                </div>
                <p className="text-sm font-bold truncate">{title}</p>
                <p className={cn('text-[11px] mt-0.5', presence?.isOnline ? 'text-[var(--arv-success)] font-medium' : 'text-arv-ink-muted')}>
                  {presenceText || (otherParticipants.length === 1 ? 'Opening secure conversation…' : 'Syncing messages…')}
                </p>
              </div>
              <div className="space-y-3 pt-2">
                <div className={cn('h-11 w-52 rounded-2xl rounded-bl-sm', 'bg-arv-surface-raised border border-arv-line')} />
                <div className={cn('h-12 w-60 rounded-2xl rounded-br-sm ml-auto', 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]')} />
                <div className={cn('h-10 w-44 rounded-2xl rounded-bl-sm', 'bg-arv-surface-raised border border-arv-line')} />
              </div>
            </div>
          ) : (
            <ChatSkeleton isDark={isDark} />
          )
        )}

        {!loading && messages.length === 0 && (
          <div className="h-full flex items-center justify-center px-3">
            {conversation && otherParticipants.length === 1 ? (
              <div
                className={cn(
                  'max-w-sm w-full rounded-3xl border p-6 text-center space-y-3.5 backdrop-blur',
                  'bg-arv-surface-raised border-arv-line shadow-sm'
                )}
              >
                <div
                  className={cn('relative w-16 h-16 mx-auto rounded-full p-[2.5px]')}
                  style={{ background: BRAND_GRADIENT }}
                >
                  {headerAvatar ? (
                    <LazyImage
                      src={headerAvatar}
                      alt={title}
                      className={cn(
                        'w-full h-full rounded-full object-cover border-2',
                        'border-[var(--arv-canvas)]'
                      )}
                    />
                  ) : (
                    <div className="w-full h-full rounded-full flex items-center justify-center text-lg font-bold bg-arv-surface-inset text-arv-ink">
                      {(title || 'C').charAt(0).toUpperCase()}
                    </div>
                  )}
                  {presence?.isOnline && (
                    <span
                      aria-label="Online"
                      className={cn(
                        'absolute bottom-0.5 right-0.5 w-3.5 h-3.5 rounded-full bg-[var(--arv-success)] border-2',
                        'border-[var(--arv-canvas)]'
                      )}
                    />
                  )}
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-center gap-1">
                    <h2 className="text-base font-bold truncate">{title}</h2>
                    {peerMeta?.verified && <CheckCircle2 className="w-4 h-4 text-[var(--arv-info)] shrink-0" aria-hidden="true" />}
                  </div>
                  {(presenceText || peerUsername) && (
                    <p className={cn('text-xs', presence?.isOnline ? 'text-[var(--arv-success)] dark:text-[var(--arv-success)] font-medium' : 'text-arv-ink-muted')}>
                      {presenceText || `@${peerUsername}`}
                    </p>
                  )}
                  <p className={cn('text-xs leading-relaxed pt-1', 'text-arv-ink-muted')}>
                    Say hello — your conversation with {title} starts here.
                  </p>
                </div>
              </div>
            ) : (
              <EmptyState
                title="No messages yet"
                description="Say hello - your conversation starts here."
              />
            )}
          </div>
        )}

        {/* Load earlier messages (spec §15 pagination) */}
        {hasMoreOlder && messages.length > 0 && (
          <div className="flex justify-center py-2">
            <button
              type="button"
              onClick={loadOlderMessages}
              disabled={loadingOlder}
              className={cn(
                'min-h-[44px] px-4 rounded-full text-xs font-semibold disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary border border-arv-line'
              )}
            >
              {loadingOlder ? 'Loading…' : 'Load earlier messages'}
            </button>
          </div>
        )}

        {renderItems.map((item, itemIdx) => {
          if (item.kind === 'date') {
            return (
              <div key={`date-${item.date}`} className="flex items-center justify-center my-4" role="separator">
                <span className={cn(
                  'text-[10px] font-semibold uppercase tracking-wider px-3 py-1 rounded-full',
                  'bg-arv-surface-inset border border-arv-line text-arv-ink-secondary'
                )}>
                  {item.label}
                </span>
              </div>
            );
          }
          if (item.kind === 'unread') {
            return (
              <div key="unread-divider" className="flex items-center gap-3 my-4" role="separator">
                <div className="flex-1 h-px bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)]" />
                <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)] px-2">
                  New messages
                </span>
                <div className="flex-1 h-px bg-[color-mix(in_srgb,var(--arv-surface-selected)_40%,transparent)]" />
              </div>
            );
          }
          const msg = item.message;
          const isOwn = msg.senderId === uid || msg.sender === 'me';
          const isActiveSearchMatch = Boolean(showInlineSearch && activeSearchMatchId && activeSearchMatchId === msg.id);
          return (
            <div
              key={msg.id}
              id={`msg-${msg.id}`}
              className={cn(
                isActiveSearchMatch && 'rounded-2xl ring-2 ring-[color-mix(in_srgb,var(--arv-warning)_80%,transparent)] ring-offset-2 ring-offset-transparent transition-shadow'
              )}
            >
            <MessageBubble
              key={`${msg.id}-bubble`}
              message={msg}
              conversationId={conversationId}
              isOwn={isOwn}
              currentUid={uid}
              peerLastReadAt={peerLastReadAt}
              peerLastDeliveredAt={peerLastDeliveredAt}
              groupReceipts={groupReceiptsByMessageId?.[msg.id] || null}
              deletedMessageIds={deletedMessageIds}
              senderName={resolveSenderLabel(msg, isOwn)}
              senderAvatar={resolveParticipantProfile(msg.senderId)?.photoURL || msg.senderPhoto || null}
              onReaction={handleReaction}
              onDelete={handleDeleteRequest}
              onRetry={handleRetryMessage}
              onRemoveFailed={handleRemoveFailed}
              onViewHistory={handleOpenHistory}
              onSave={toggleSaveMessage}
              isSaved={Boolean(savedIds[msg.id])}
              onReply={handleReply}
              onForward={openForwardPicker}
              onEdit={isOwn ? handleEdit : undefined}
              onPin={
                (conversation?.type === 'direct'
                  ? Boolean(uid && conversation?.participants?.includes(uid))
                  : canPinGroupMessage(conversation, uid))
                  ? handleTogglePin
                  : undefined
              }
              onJumpToMessage={jumpToMessage}
              onOpenViewOnce={handleOpenViewOnce}
              openedViewOnceIds={openedViewOnceIds}
              onNavigate={navigate}
              isPinned={pinnedIds.includes(msg.id)}
              onReport={handleReportRequest}
              onVotePoll={handleVotePoll}
              onClosePoll={handleClosePoll}
              selectionMode={selectionMode}
              isSelected={Boolean(selectedIds[msg.id])}
              onToggleSelect={toggleSelectMessage}
              onEnterSelectionMode={enterSelectionMode}
              onMessageInfo={handleMessageInfoRequest}
              onOpenMediaLightbox={handleOpenMediaLightboxRequest}
              isGroup={conversation?.participantCount > 2}
              isGroupStart={item.groupStart}
              isGroupEnd={item.groupEnd}
              highlightQuery={showInlineSearch ? inlineSearchQuery.trim() : ''}
              preferMenuBelow={itemIdx < 3}
              participantProfiles={participantProfiles}
            />
            </div>
          );
        })}

        {/* Scroll-to-bottom / Jump-to-latest pill (spec §51) */}
        {!atBottom && (
          <div className="sticky bottom-3 z-10 flex justify-end pointer-events-none pr-1">
            <button
              type="button"
              onClick={() => {
                try {
                  messagesEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
                } catch (error) { logIgnored('src/screens/ChatScreen.jsx:3388')(error); /* noop */ }
                bottomCountRef.current = messagesRef.current?.length || 0;
                setNewSinceScroll(0);
                setAtBottom(true);
              }}
              style={{ background: BRAND_GRADIENT }}
              className="pointer-events-auto min-h-[44px] flex items-center gap-1.5 px-4 rounded-full text-onmedia text-xs font-bold shadow-xl hover:brightness-110 active:scale-95 transition-all tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              aria-label={newSinceScroll > 0 ? `Jump to ${newSinceScroll} new message${newSinceScroll > 1 ? 's' : ''}` : 'Scroll to latest messages'}
            >
              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
              {newSinceScroll > 0 ? `${newSinceScroll} new` : 'Latest'}
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </main>

      {/* Conversation info panel: enhanced dossier, theme/wallpaper, security, controls & shared archive */}
      {showInfoPanel && (
        <div className={cn('fixed inset-0 z-50 arv-media-overlay flex justify-end', blurEnabled ? '' : '')} onClick={() => setShowInfoPanel(false)}>
          <div
            data-material-tier={tier}
            className={cn(
              'arv-glass-f w-full max-w-md h-full overflow-y-auto p-4 sm:p-5 space-y-4',
              'text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
            ref={infoPanelDialog.dialogRef} onKeyDown={infoPanelDialog.handleKeyDown} tabIndex={-1} role="dialog"
            aria-modal="true"
            aria-label="Conversation details"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-bold text-base leading-tight">Conversation details</h2>
                <p className={cn('text-[11px] mt-0.5', 'text-arv-ink-muted')}>
                  {conversation?.type === 'channel'
                    ? 'Channel overview & media'
                    : conversation?.type === 'group' || otherParticipants.length > 1
                      ? 'Group space, members & controls'
                      : 'Profile, privacy & shared history'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInfoPanel(false)}
                aria-label="Close details"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {/* 1:1 Peer Identity OR Group/Channel Hero Dossier */}
            {otherParticipants.length === 1 ? (
              <div
                className={cn(
                  'rounded-2xl border p-4 space-y-3',
                  'bg-arv-surface-raised border-arv-line'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={cn('relative shrink-0 rounded-full', peerMeta?.hasVibe && 'p-[2px]')}
                    style={peerMeta?.hasVibe ? { background: BRAND_GRADIENT } : undefined}
                  >
                    <LazyImage
                      src={headerAvatar}
                      alt={title}
                      className="w-12 h-12 rounded-full object-cover"
                    />
                    {presence?.isOnline && (
                      <span
                        aria-label="Online"
                        className={cn(
                          'absolute bottom-0 right-0 w-3 h-3 rounded-full bg-[var(--arv-success)] border-2',
                          'border-[var(--arv-canvas)]'
                        )}
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="font-bold text-sm truncate">{title}</span>
                      {peerMeta?.verified && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                      {peerMeta?.level && (
                        <span className="text-[11px] font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] tabular-nums">
                          Lv.{peerMeta.level}{peerMeta.rank ? ` · ${peerMeta.rank}` : ''}
                        </span>
                      )}
                      {presenceText && (
                        <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">
                          {peerMeta?.level ? `· ${presenceText}` : presenceText}
                        </span>
                      )}
                    </div>
                    {peerMeta?.bio && (
                      <p className={cn('text-xs mt-1.5 line-clamp-2 leading-snug', 'text-arv-ink-secondary')}>
                        {peerMeta.bio}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowInfoPanel(false);
                      navigate(`/profile/${otherParticipants[0]}`);
                    }}
                    className={cn(
                      'flex-1 min-h-[44px] rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                    )}
                  >
                    <UserIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>View Profile</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowInfoPanel(false);
                      navigate(`/gift/${otherParticipants[0]}`);
                    }}
                    style={{ background: BRAND_GRADIENT }}
                    className="flex-1 min-h-[44px] rounded-xl text-xs font-semibold text-onmedia flex items-center justify-center gap-1.5 shadow-sm hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Gift className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Send Gift</span>
                  </button>
                </div>
              </div>
            ) : (
              <div
                className={cn(
                  'rounded-2xl border p-4 space-y-3',
                  'bg-arv-surface-raised border-arv-line'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  {headerAvatar ? (
                    <LazyImage
                      src={headerAvatar}
                      alt={title}
                      className="w-12 h-12 rounded-2xl object-cover shrink-0 border border-white/10"
                    />
                  ) : (
                    <div
                      className="w-12 h-12 rounded-2xl flex items-center justify-center text-onmedia font-bold text-base shrink-0"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      {(title || 'G').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold text-sm truncate">{title}</span>
                      <span className={cn(
                        'text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full shrink-0',
                        'bg-arv-surface-inset text-arv-ink'
                      )}>
                        {conversation?.type === 'channel' ? 'Channel' : 'Group'}
                      </span>
                    </div>
                    <p className={cn('text-xs mt-0.5 tabular-nums', 'text-arv-ink-muted')}>
                      {(conversation?.participantCount || conversation?.participants?.length || 1)} member{(conversation?.participantCount || conversation?.participants?.length || 1) === 1 ? '' : 's'}
                    </p>
                    {conversation?.description && (
                      <p className={cn('text-xs mt-1.5 line-clamp-2 leading-snug', 'text-arv-ink-secondary')}>
                        {conversation.description}
                      </p>
                    )}
                  </div>
                </div>

                {Array.isArray(conversation?.participants) && conversation.participants.length > 0 && (
                  <div className="pt-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className={cn('text-[11px] font-semibold uppercase tracking-wider', 'text-arv-ink-muted')}>
                        Members
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowInfoPanel(false);
                          navigate(`/messages/${conversationId}/info`);
                        }}
                        className="text-xs font-semibold text-[var(--arv-brand-violet)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded px-1"
                      >
                        Manage all
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                      {conversation.participants.slice(0, 8).map((memberId) => {
                        const mp = resolveParticipantProfile(memberId);
                        const memberName = memberId === uid ? 'You' : resolveActorName([mp?.displayName, mp?.username], memberId);
                        const memberPhoto = getSafeAvatarUrl(mp?.photoURL, memberName, memberId);
                        return (
                          <button
                            key={memberId}
                            type="button"
                            onClick={() => {
                              setShowInfoPanel(false);
                              navigate(memberId === uid ? '/profile' : `/profile/${memberId}`);
                            }}
                            title={memberName}
                            aria-label={`View ${memberName}'s profile`}
                            className={cn(
                              'min-h-[44px] flex items-center gap-1.5 pl-1.5 pr-2.5 rounded-full border shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                              'bg-arv-surface-inset border-arv-line hover:bg-[var(--arv-surface-hover)]'
                            )}
                          >
                            <LazyImage src={memberPhoto} alt={memberName} className="w-7 h-7 rounded-full object-cover" />
                            <span className="text-xs font-medium max-w-[84px] truncate">{memberName}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowInfoPanel(false);
                      navigate(`/messages/${conversationId}/info`);
                    }}
                    className={cn(
                      'flex-1 min-h-[44px] rounded-xl text-xs font-semibold border flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                    )}
                  >
                    <Users className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Group Info &amp; Roles</span>
                  </button>
                  {canInviteMembers && (
                    <button
                      type="button"
                      onClick={() => setShowAddMembersModal(true)}
                      style={{ background: BRAND_GRADIENT }}
                      className="flex-1 min-h-[44px] rounded-xl text-xs font-semibold text-onmedia flex items-center justify-center gap-1.5 shadow-sm hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Add Members</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Active Theme & Custom Wallpaper Quick Card */}
            <button
              type="button"
              onClick={() => {
                setShowInfoPanel(false);
                navigate(`/messages/${conversationId}/settings`);
              }}
              className={cn(
                'w-full min-h-[64px] rounded-2xl border p-3 flex items-center gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-arv-surface-raised border-arv-line hover:bg-[var(--arv-surface-hover)]'
              )}
            >
              <div
                className="w-11 h-11 rounded-xl shrink-0 border border-white/15 bg-cover bg-center flex items-center justify-center overflow-hidden"
                style={
                  customWallpaper?.imageUrl
                    ? { backgroundImage: `url("${customWallpaper.imageUrl.replace(/"/g, '\\"')}")` }
                    : { backgroundImage: activeChatTheme.previewGradient }
                }
              >
                {!customWallpaper?.imageUrl && <Palette className="w-4 h-4 text-onmedia drop-shadow" aria-hidden="true" />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-bold truncate">
                  {customWallpaper?.imageUrl ? 'Custom Device Wallpaper' : activeChatTheme.name}
                </p>
                <p className={cn('text-[11px] truncate mt-0.5', 'text-arv-ink-muted')}>
                  {customWallpaper?.imageUrl
                    ? `${Math.round((themeConfig.dimOpacity || 0) * 100)}% dim · Tap to change or upload`
                    : `${activeChatTheme.description} · Customize`}
                </p>
              </div>
              <ChevronRight className="w-4 h-4 opacity-60 shrink-0" aria-hidden="true" />
            </button>

            {/* Privacy & Retention Live Status */}
            <div
              className={cn(
                'rounded-2xl border p-3.5 space-y-2.5 text-xs',
                'bg-arv-surface-raised border-arv-line'
              )}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[var(--arv-success)]" aria-hidden="true" />
                  <span>Privacy &amp; Retention</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setShowInfoPanel(false);
                    navigate(`/messages/${conversationId}/settings`);
                  }}
                  className="text-[11px] font-semibold text-[var(--arv-brand-violet)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded px-1"
                >
                  Edit
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className={cn('rounded-xl p-2 border', 'bg-arv-surface-inset border-arv-line')}>
                  <div className="flex items-center gap-1 text-[10px] font-semibold opacity-70">
                    <Lock className="w-3 h-3 text-[var(--arv-success)]" aria-hidden="true" />
                    <span>Security</span>
                  </div>
                  <p className="font-bold text-[11px] mt-0.5 truncate">Protected</p>
                </div>
                <div className={cn('rounded-xl p-2 border', 'bg-arv-surface-inset border-arv-line')}>
                  <div className="flex items-center gap-1 text-[10px] font-semibold opacity-70">
                    <Timer className="w-3 h-3 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                    <span>Timer</span>
                  </div>
                  <p className="font-bold text-[11px] mt-0.5 truncate tabular-nums">{disappearingLabel || 'Off'}</p>
                </div>
                <div className={cn('rounded-xl p-2 border', 'bg-arv-surface-inset border-arv-line')}>
                  <div className="flex items-center gap-1 text-[10px] font-semibold opacity-70">
                    <Eye className="w-3 h-3 text-[var(--arv-info)]" aria-hidden="true" />
                    <span>Receipts</span>
                  </div>
                  <p className="font-bold text-[11px] mt-0.5 truncate">{conversation?.disableReadReceipts ? 'Off' : 'On'}</p>
                </div>
              </div>
            </div>

            {/* Quick Conversation Controls */}
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={handleToggleConvPin}
                className={cn(
                  'min-h-[58px] py-2 px-1 rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isConversationPinned
                    ? 'border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]'
                    : 'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
                )}
              >
                <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isConversationPinned ? 'Unpin' : 'Pin'}</span>
              </button>
              <button
                type="button"
                onClick={handleToggleConvMute}
                className={cn(
                  'min-h-[58px] py-2 px-1 rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isConversationMuted
                    ? 'border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]'
                    : 'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
                )}
              >
                {isConversationMuted ? <Bell className="w-3.5 h-3.5" aria-hidden="true" /> : <BellOff className="w-3.5 h-3.5" aria-hidden="true" />}
                <span>{isConversationMuted ? 'Unmute' : 'Mute'}</span>
              </button>
              <button
                type="button"
                onClick={handleToggleConvArchive}
                className={cn(
                  'min-h-[58px] py-2 px-1 rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isConversationArchived
                    ? 'border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]'
                    : 'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
                )}
              >
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isConversationArchived ? 'Unarchive' : 'Archive'}</span>
              </button>
              {otherParticipants.length === 1 && (
                <button
                  type="button"
                  onClick={handleBlockPeer}
                  className={cn(
                    'min-h-[58px] py-2 px-1 rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center gap-1 transition-colors text-[var(--arv-error)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    'border-arv-line hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)]'
                  )}
                >
                  <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Block</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={handleExportChat}
                disabled={exportingChat}
                className={cn(
                  'min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{exportingChat ? 'Exporting' : 'Export'}</span>
              </button>
              <button
                type="button"
                onClick={() => setConvActionModal('clear')}
                className={cn(
                  'min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clear</span>
              </button>
              <button
                type="button"
                onClick={() => setConvActionModal('delete')}
                className={cn(
                  'min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors text-[var(--arv-error)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'border-arv-line hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)]'
                )}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>

            {/* Tabs */}
            <div className="flex gap-1 p-1 rounded-xl overflow-x-auto no-scrollbar bg-arv-surface-inset">
              {[
                { id: 'pinned', label: 'Pinned', icon: Pin },
                { id: 'media', label: 'Media', icon: ImageIcon },
                { id: 'files', label: 'Files', icon: FileText },
                { id: 'links', label: 'Links', icon: Globe },
                { id: 'shared', label: 'Shared', icon: Sparkles },
                { id: 'saved', label: 'Saved', icon: Bookmark },
                { id: 'search', label: 'Search', icon: Search },
              ].map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setInfoTab(tab.id)}
                    aria-pressed={infoTab === tab.id}
                    style={infoTab === tab.id ? { background: BRAND_GRADIENT } : undefined}
                    className={cn(
                      'min-h-[44px] flex items-center justify-center gap-1 px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      infoTab === tab.id
                        ? 'text-onmedia shadow'
                        : 'text-arv-ink-secondary hover:text-arv-ink'
                    )}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {infoPanelError && (
              <div className="mb-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] px-3 py-2 text-xs text-[var(--arv-error)] dark:text-[var(--arv-error)]" role="alert">
                {infoPanelError}
              </div>
            )}

            {infoTab === 'pinned' && (
              <div className="space-y-2">
                {pinnedMessages.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No pinned messages yet</p>
                ) : (
                  pinnedMessages.map((p) => {
                    const pid = typeof p === 'string' ? p : p.id;
                    const msgObj = typeof p === 'string' ? null : p;
                    const sender = msgObj ? resolveSenderLabel(msgObj, msgObj.senderId === uid) : 'Pinned message';
                    const preview = msgObj?.content || (msgObj?.type ? `(${msgObj.type} message)` : 'Jump to message');
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => jumpToMessage(pid)}
                        className={cn(
                          'w-full min-h-[44px] text-left p-3 rounded-xl text-xs border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                          'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                        )}
                      >
                        <span className="font-semibold block">{sender}</span>
                        <span className="block text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5 truncate">{preview}</span>
                      </button>
                    );
                  })
                )}
                {conversation?.type === 'group' && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowInfoPanel(false);
                      navigate(`/messages/${conversationId}/info`);
                    }}
                    className={cn(
                      'w-full min-h-[44px] mt-3 py-2.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    )}
                  >
                    Group info &amp; members
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowInfoPanel(false);
                    navigate(`/messages/${conversationId}/settings`);
                  }}
                  className="w-full min-h-[44px] mt-2 py-2.5 rounded-xl text-xs font-semibold border border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Conversation settings
                </button>
              </div>
            )}

            {infoTab === 'media' && (
              <div>
                {sharedMedia.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No shared media yet</p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {sharedMedia.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          const hasVisual = galleryMedia.some((g) => g.id === m.id);
                          if (hasVisual) {
                            setShowInfoPanel(false);
                            setLightboxMediaId(m.id);
                          } else {
                            jumpToMessage(m.id);
                          }
                        }}
                        className="aspect-square rounded-xl overflow-hidden border border-arv-line dark:border-white/10"
                        aria-label={`Open media message ${m.id}`}
                      >
                        {m.media?.url || m.media?.downloadUrl ? (
                          <LazyImage src={m.media.url || m.media.downloadUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                        ) : (
                          <div className="w-full h-full bg-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] flex items-center justify-center">
                            <ImageIcon className="w-5 h-5 text-[var(--arv-brand-violet)]" />
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {infoTab === 'files' && (
              <div className="space-y-2">
                {loadingSharedTab ? (
                  <TopAppLoadingBanner isAnimating={true} label="Loading files..." />
                ) : sharedFiles.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No shared files yet</p>
                ) : (
                  sharedFiles.map((f) => {
                    const fileUrl = sanitizeExternalUrl(f.media?.url || f.media?.downloadUrl);
                    return (
                      <div
                        key={f.id}
                        className={cn(
                          'p-3 rounded-xl border flex items-center justify-between gap-2 text-xs',
                          'bg-arv-surface-inset border-arv-line'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => jumpToMessage(f.id)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                        >
                          <FileText className="w-4 h-4 text-[var(--arv-info)] shrink-0" aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="font-semibold truncate">{f.media?.name || f.content || 'Attachment'}</p>
                            <p className="text-[11px] opacity-70 truncate">{resolveSenderLabel(f, f.senderId === uid)}</p>
                          </div>
                        </button>
                        {fileUrl && (
                          <a
                            href={fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[44px] inline-flex items-center px-3.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)] font-semibold shrink-0 hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_25%,transparent)] transition-colors"
                          >
                            Open
                          </a>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {infoTab === 'links' && (
              <div className="space-y-2">
                {loadingSharedTab ? (
                  <TopAppLoadingBanner isAnimating={true} label="Loading links..." />
                ) : sharedLinks.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No shared links yet</p>
                ) : (
                  sharedLinks.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => jumpToMessage(l.id)}
                      className={cn(
                        'w-full text-left p-3 rounded-xl border text-xs space-y-1',
                        'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                      )}
                    >
                      <p className="font-semibold truncate text-[var(--arv-brand-violet)]">{l.linkPreview?.url || l.content}</p>
                      <p className="text-[11px] opacity-70 truncate">{resolveSenderLabel(l, l.senderId === uid)}</p>
                    </button>
                  ))
                )}
              </div>
            )}

            {infoTab === 'shared' && (
              <div className="space-y-2">
                {loadingSharedTab ? (
                  <TopAppLoadingBanner isAnimating={true} label="Loading shared items..." />
                ) : sharedContentItems.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No shared posts, Vibes, or Sparks yet</p>
                ) : (
                  sharedContentItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setShowInfoPanel(false);
                        navigate(resolveSharedContentRoute(item.sharedContent));
                      }}
                      className={cn(
                        'w-full text-left p-3 rounded-xl border text-xs space-y-1',
                        'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                      )}
                    >
                      <p className="text-[10px] font-bold uppercase tracking-wide text-[var(--arv-brand-violet)]">
                        {item.sharedContent?.contentType || 'post'}
                      </p>
                      <p className="font-semibold truncate">{item.sharedContent?.title || item.content || 'View shared item'}</p>
                    </button>
                  ))
                )}
              </div>
            )}

            {infoTab === 'saved' && (
              <div>
                {savedMessages.length === 0 ? (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">No saved messages yet — long-press a message and choose Save</p>
                ) : (
                  <div className="space-y-2">
                    {savedMessages.map((m) => {
                      const unavailable = m.unavailable === true;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={unavailable ? undefined : () => jumpToMessage(m.id)}
                          disabled={unavailable}
                          className={cn(
                            'w-full text-left p-3 rounded-xl text-xs border',
                            unavailable && 'opacity-60 cursor-not-allowed',
                            'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                          )}
                        >
                          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block mb-0.5">
                            {resolveSenderLabel(m, m.senderId === uid)} · {m.createdAt?.toDate ? format(m.createdAt.toDate(), 'p') : ''}
                          </span>
                          <span className="line-clamp-2">
                            {unavailable ? 'Message no longer available' : (m.content || (m.media ? 'Media message' : 'Message'))}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {infoTab === 'search' && (
              <div>
                <div className="flex gap-2 mb-3">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && runSearch()}
                    placeholder="Search this conversation…"
                    aria-label="Search messages"
                    className={cn(
                      'flex-1 min-h-[44px] px-3.5 rounded-xl text-sm outline-none border focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                      'bg-arv-surface-inset border-arv-line text-arv-ink placeholder:text-arv-ink-muted'
                    )}
                  />
                  <button
                    type="button"
                    onClick={runSearch}
                    disabled={searching || !searchQuery.trim()}
                    style={{ background: BRAND_GRADIENT }}
                    className="min-h-[44px] px-4 rounded-xl text-onmedia text-xs font-bold disabled:opacity-50 hover:brightness-105 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    {searching ? '…' : 'Search'}
                  </button>
                </div>
                {searchResults && (
                  <div className="space-y-2">
                    {searchResults.length === 0 ? (
                      <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary text-center py-8">
                        {searchMeta?.truncated
                          ? `No matches in the most recent ${searchMeta.scanned ?? 100} messages. Older messages were not searched.`
                          : 'No results'}
                      </p>
                    ) : (
                      searchResults.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => jumpToMessage(r.id)}
                          className={cn(
                            'w-full text-left p-3 rounded-xl text-xs border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                            'bg-arv-surface-inset border-arv-line hover:border-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)]'
                          )}
                        >
                          <span className="text-arv-ink-secondary dark:text-arv-ink-secondary block mb-0.5">
                            {resolveSenderLabel(r, r.senderId === uid)} · {r.createdAt?.toDate ? format(r.createdAt.toDate(), 'p') : ''}
                          </span>
                          <span className="line-clamp-2">{r.content || '(media message)'}</span>
                        </button>
                      ))
                    )}
                    {searchResults.length > 0 && searchMeta?.truncated && (
                      <p className="text-[11px] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-center">
                        Search covered the most recent {searchMeta.scanned ?? 100} messages only.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Message report dialog — reasons mirror the shared report taxonomy */}
      {reportTarget && (
        <div className={cn('fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')} ref={reportDialog.dialogRef} onKeyDown={reportDialog.handleKeyDown} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Report message">
          <div
            className={cn(
              'w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl border p-5 space-y-4 max-h-[85vh] overflow-y-auto',
              'arv-glass-f text-arv-ink'
            )}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-base">Report message</h2>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                aria-label="Close report dialog"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className={cn('text-xs', 'text-arv-ink-muted')}>
              Your report is confidential. Choose the reason that best applies.
            </p>
            <div className="space-y-1.5">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => setReportReason(r.value)}
                  aria-pressed={reportReason === r.value}
                  className={cn(
                    'w-full min-h-[44px] text-left px-3.5 py-2.5 rounded-xl text-sm font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    reportReason === r.value
                      ? 'border-[var(--arv-brand-violet)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] text-[var(--arv-brand-violet)]'
                      : 'border-arv-line hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <textarea aria-label="Add details (optional)"
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value.slice(0, 500))}
              rows={3}
              placeholder="Add details (optional)"
              className={cn(
                'w-full rounded-xl border px-3 py-2.5 text-sm resize-none focus:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                'bg-arv-surface-inset border-arv-line text-arv-ink placeholder:text-arv-ink-muted'
              )}
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className={cn('flex-1 min-h-[44px] rounded-2xl text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)]')}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitReport}
                disabled={submittingReport || !reportReason}
                className="flex-1 min-h-[44px] rounded-2xl text-sm font-semibold bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {submittingReport ? 'Submitting…' : 'Submit report'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Request delivered notice */}
      {requestNotice && (
        <div className="relative z-10 max-w-4xl mx-auto w-full px-3 pb-1">
          <div className={cn(
            'flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-xs',
            'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
          )}>
            <span>{requestNotice}</span>
            <button type="button" onClick={() => setRequestNotice(null)} aria-label="Dismiss notice" className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Reply banner — inset surface, no thick left accent border */}
      {replyTo && (
        <div className={cn('relative z-10 max-w-4xl mx-auto w-full px-3')}>
          <div className={cn(
            'flex items-center gap-2 rounded-t-2xl border border-b-0 px-3 py-2',
            'bg-arv-surface-inset border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]'
          )}>
            <Reply className="w-4 h-4 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold text-[var(--arv-brand-violet)]">Replying to {replyTo.senderName}</p>
              <p className="text-[11px] truncate opacity-75">{replyTo.content || '(media message)'}</p>
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              aria-label="Cancel reply"
              className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary')}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Typing indicator */}
      {typingText && !loading && (
        <div className="relative z-10 max-w-4xl mx-auto w-full px-3 sm:px-4 pb-1.5">
          <div
            className={cn(
              'inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-medium border',
              blurEnabled && 'backdrop-blur',
              'bg-arv-surface-raised border-arv-line text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
            )}
          >
            <span className="inline-flex items-center gap-0.5" aria-hidden="true">
              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '0ms' }} />
              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '180ms' }} />
              <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: '360ms' }} />
            </span>
            <span>{typingText}</span>
          </div>
        </div>
      )}

      {/* Scheduled messages indicator bar */}
      {scheduledMessages.length > 0 && (
        <div className="relative z-10 max-w-4xl mx-auto w-full px-3 pb-1">
          <button
            type="button"
            onClick={() => setShowScheduledModal(true)}
            className={cn(
              'w-full min-h-[40px] flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              'bg-arv-surface-inset border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] dark:text-[var(--arv-brand-soft-violet)]'
            )}
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <CalendarClock className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              {scheduledMessages.length} scheduled message{scheduledMessages.length > 1 ? 's' : ''}
            </span>
            <span className="text-[11px] font-bold underline">Manage</span>
          </button>
        </div>
      )}

      {/* Multi-select bulk actions bar */}
      {selectionMode && (
        <div className="relative z-10 max-w-4xl mx-auto w-full px-3 pb-1">
          <div
            className={cn(
              'flex items-center justify-between gap-2 rounded-2xl border px-3 py-2',
              'bg-arv-surface-inset border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] text-arv-ink shadow-sm'
            )}
          >
            <span className="inline-flex items-center gap-1.5 text-xs font-bold">
              <CheckSquare className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              {selectedMessagesList.length} selected
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={selectedMessagesList.length === 0}
                onClick={handleBulkCopy}
                className={cn('min-h-[40px] px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)]')}
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copy
              </button>
              <button
                type="button"
                disabled={selectedMessagesList.length === 0}
                onClick={handleBulkForward}
                className={cn('min-h-[40px] px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)]')}
              >
                <Forward className="w-3.5 h-3.5" aria-hidden="true" />
                Forward
              </button>
              <button
                type="button"
                disabled={selectedMessagesList.length === 0}
                onClick={handleBulkDelete}
                className="min-h-[40px] px-2.5 rounded-xl text-xs font-semibold flex items-center gap-1 text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] disabled:opacity-40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Delete
              </button>
              <button
                type="button"
                onClick={() => { setSelectionMode(false); setSelectedIds({}); }}
                className={cn('min-h-[40px] px-2.5 rounded-xl text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'text-arv-ink-muted hover:text-arv-ink')}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Input */}
      <div className="relative z-10 max-w-4xl mx-auto w-full">
        <MessageInput
          conversationId={conversationId}
          replyTo={replyTo}
          editingMessage={editingMessage}
          onCancelEdit={() => setEditingMessage(null)}
          uploadProgress={uploadProgress}
          onCancelUpload={handleCancelUpload}
          onSendMessage={handleSendMessage}
          onSendMedia={handleSendMedia}
          onScheduleMessage={handleScheduleMessage}
          droppedFiles={droppedFiles}
          onClearDroppedFiles={() => setDroppedFiles(null)}
          onTyping={handleTyping}
          onOpenGift={otherParticipants.length === 1 ? () => navigate(`/gift/${otherParticipants[0]}`) : undefined}
          mentionCandidates={mentionCandidates}
          recentMessages={messages.slice(-6)}
          keyboardOpen={keyboardOpen}
          hasCustomBackdrop={hasActiveBackdrop}
          theme={isDark ? 'dark' : 'light'}
          disabled={!conversation}
        />
      </div>

      {/* Delete Message Scope Modal (Delete for me vs Delete for everyone) */}
      {deleteTarget && (
        <div
          className={cn('fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')}
          ref={deleteDialog.dialogRef} onKeyDown={deleteDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="Delete message"
          onClick={() => !deletingMessage && setDeleteTarget(null)}
        >
          <div
            className={cn(
              'w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl border p-5 space-y-3',
              'arv-glass-f text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-[var(--arv-error)]" aria-hidden="true" />
                <span>Delete message</span>
              </h3>
              <button
                type="button"
                disabled={deletingMessage}
                onClick={() => setDeleteTarget(null)}
                aria-label="Close delete dialog"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className={cn('text-xs', 'text-arv-ink-muted')}>
              Choose whether to hide this message only for your account or remove it for everyone in this conversation.
            </p>
            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={deletingMessage}
                onClick={() => handleConfirmDelete(false)}
                className={cn(
                  'w-full min-h-[44px] rounded-2xl text-sm font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  'border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                Delete for me
              </button>
              {(deleteTarget.senderId === uid || isGroupModeratorOrAdmin) && !deleteTarget._local && (
                <button
                  type="button"
                  disabled={deletingMessage}
                  onClick={() => handleConfirmDelete(true)}
                  className="w-full min-h-[44px] rounded-2xl text-sm font-semibold bg-[var(--arv-error)] text-onmedia hover:bg-[var(--arv-error)] transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Delete for everyone
                </button>
              )}
              <button
                type="button"
                disabled={deletingMessage}
                onClick={() => setDeleteTarget(null)}
                className={cn('w-full min-h-[44px] rounded-2xl text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'text-arv-ink-muted hover:text-arv-ink')}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit History Modal */}
      {historyModal && (
        <div
          className={cn('fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')}
          ref={historyDialog.dialogRef} onKeyDown={historyDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="Message edit history"
          onClick={() => setHistoryModal(null)}
        >
          <div
            className={cn(
              'w-full sm:max-w-md max-h-[75vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border p-5 space-y-3',
              'arv-glass-f text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Clock className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                <span>Edit history</span>
              </h3>
              <button
                type="button"
                onClick={() => setHistoryModal(null)}
                aria-label="Close edit history"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className={cn('p-3 rounded-xl border text-xs', 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)]')}>
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-brand-violet)] block mb-1">Current version</span>
              <p className="whitespace-pre-wrap">{historyModal.message?.content}</p>
            </div>
            {historyModal.loading ? (
              <TopAppLoadingBanner isAnimating={true} label="Loading history..." />
            ) : historyModal.error ? (
              <p className="text-xs text-[var(--arv-error)]">{historyModal.error}</p>
            ) : historyModal.entries.length === 0 ? (
              <p className={cn('text-xs text-center py-4', 'text-arv-ink-muted')}>
                No earlier versions recorded.
              </p>
            ) : (
              <div className="space-y-2">
                {historyModal.entries.map((entry, idx) => (
                  <div
                    key={entry.id || idx}
                    className={cn('p-3 rounded-xl border text-xs space-y-1', 'bg-arv-surface-inset border-arv-line')}
                  >
                    <span className="text-[10px] opacity-65 block">
                      {entry.editedAt?.toDate
                        ? format(entry.editedAt.toDate(), 'PPp')
                        : entry.editedAt
                          ? format(new Date(entry.editedAt), 'PPp')
                          : `Previous version ${idx + 1}`}
                    </span>
                    <p className="whitespace-pre-wrap">{entry.previousContent || entry.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* View-once ephemeral media modal */}
      {activeViewOnce && (
        <div
          className={cn('fixed inset-0 z-[70] flex flex-col items-center justify-center p-4', blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]' : 'bg-arv-canvas')}
          ref={viewOnceDialog.dialogRef} onKeyDown={viewOnceDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="View once media"
        >
          <div className="w-full max-w-2xl flex items-center justify-between mb-3 text-onmedia">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--arv-brand-violet)]">
              <EyeOff className="w-4 h-4" aria-hidden="true" />
              <span>View-once media · Closes permanently after viewing</span>
            </div>
            <button
              type="button"
              onClick={() => setActiveViewOnce(null)}
              aria-label="Close view once media"
              className="min-w-[44px] min-h-[44px] rounded-full bg-white/10 hover:bg-white/20 text-onmedia flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <div className="max-w-2xl max-h-[80vh] w-full flex items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-black">
            {(activeViewOnce.media?.mediaKind === 'video' || activeViewOnce.media?.mimeType?.startsWith('video/')) ? (
              <video
                src={activeViewOnce.media?.url || activeViewOnce.media?.downloadUrl}
                controls
                autoPlay
                className="max-w-full max-h-[75vh] object-contain"
              />
            ) : (
              <LazyImage
                src={activeViewOnce.media?.url || activeViewOnce.media?.downloadUrl}
                alt={activeViewOnce.content || 'View-once photo'}
                className="max-w-full max-h-[75vh] object-contain"
              />
            )}
          </div>
          {activeViewOnce.content && (
            <p className="mt-3 text-sm text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] text-center max-w-lg">
              {activeViewOnce.content}
            </p>
          )}
        </div>
      )}

      {/* Forward picker */}
      {forwardTarget && (
        <div className={cn('fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')} onClick={() => !forwarding && setForwardTarget(null)}>
          <div
            className={cn('w-full sm:max-w-md max-h-[70vh] rounded-t-3xl sm:rounded-3xl overflow-hidden flex flex-col border', 'arv-glass-f text-arv-ink')}
            onClick={(e) => e.stopPropagation()}
            ref={forwardDialog.dialogRef} onKeyDown={forwardDialog.handleKeyDown} tabIndex={-1} role="dialog"
            aria-modal="true"
            aria-label="Forward message"
          >
            <div className={cn('flex items-center justify-between px-4 py-3 border-b', 'border-arv-line')}>
              <h3 className="font-bold text-sm">Forward to</h3>
              <button type="button" onClick={() => setForwardTarget(null)} aria-label="Close" className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}>
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {forwardConversations.length === 0 ? (
                <p className="text-sm text-arv-ink-muted text-center py-8">No other conversations to forward to.</p>
              ) : (
                forwardConversations.map((c) => {
                  const other = asArray(c.participantDetails).find((p) => p.id !== uid);
                  const name = c.title || other?.displayName || other?.name || 'Conversation';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      disabled={forwarding}
                      onClick={() => handleForwardTo(c.id)}
                      className={cn('w-full min-h-[48px] flex items-center gap-3 p-3 rounded-xl text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'hover:bg-[var(--arv-surface-hover)]')}
                    >
                      <div
                        style={{ background: BRAND_GRADIENT }}
                        className="w-9 h-9 rounded-full flex items-center justify-center text-onmedia text-xs font-bold shrink-0"
                      >
                        {name.charAt(0).toUpperCase()}
                      </div>
                      <span className="text-sm font-medium truncate">{name}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Scheduled Messages Modal */}
      {showScheduledModal && (
        <div
          className={cn('fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')}
          ref={scheduledDialog.dialogRef} onKeyDown={scheduledDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="Scheduled messages"
          onClick={() => setShowScheduledModal(false)}
        >
          <div
            className={cn(
              'w-full sm:max-w-md max-h-[75vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border p-5 space-y-3',
              'arv-glass-f text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                <span>Scheduled messages</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowScheduledModal(false)}
                aria-label="Close scheduled messages"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {scheduledMessages.length === 0 ? (
              <p className={cn('text-xs text-center py-6', 'text-arv-ink-muted')}>
                No scheduled messages pending.
              </p>
            ) : (
              <div className="space-y-2">
                {scheduledMessages.map((sched) => {
                  const when = sched.scheduledFor?.toDate
                    ? sched.scheduledFor.toDate()
                    : sched.scheduledFor
                      ? new Date(sched.scheduledFor)
                      : null;
                  return (
                    <div
                      key={sched.id}
                      className={cn('p-3 rounded-2xl border space-y-2', 'bg-arv-surface-inset border-arv-line')}
                    >
                      <p className="text-sm font-medium whitespace-pre-wrap">{sched.content || sched.pollQuestion || '(Scheduled item)'}</p>
                      <div className="flex items-center justify-between gap-2 text-[11px] opacity-75">
                        <span>{when && !Number.isNaN(when.getTime()) ? format(when, 'PPp') : 'Pending'}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSendScheduledNow(sched.id)}
                            className="px-2.5 py-1 rounded-lg bg-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)] text-onmedia font-semibold inline-flex items-center gap-1"
                          >
                            <Send className="w-3 h-3" aria-hidden="true" />
                            Send now
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCancelScheduled(sched.id)}
                            className="px-2.5 py-1 rounded-lg bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)] font-semibold"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Message Delivery & Read Receipts Info Modal */}
      {infoTarget && (
        <div
          className={cn('fixed inset-0 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')}
          ref={infoDialog.dialogRef} onKeyDown={infoDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="Message info"
          onClick={() => setInfoTarget(null)}
        >
          <div
            className={cn(
              'w-full sm:max-w-md max-h-[75vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border p-5 space-y-3',
              'arv-glass-f text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--arv-brand-violet)]" aria-hidden="true" />
                <span>Message info</span>
              </h3>
              <button
                type="button"
                onClick={() => setInfoTarget(null)}
                aria-label="Close message info"
                className={cn('min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-colors', 'hover:bg-[var(--arv-surface-hover)] text-arv-ink')}
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className={cn('p-3 rounded-2xl border text-xs', 'bg-arv-surface-inset border-arv-line')}>
              <p className="font-medium line-clamp-3">{infoTarget.content || infoTarget.pollQuestion || `(${infoTarget.type})`}</p>
              <p className="text-[11px] opacity-65 mt-1">
                Sent {toEpochMs(infoTarget.createdAt) > 0 ? format(new Date(toEpochMs(infoTarget.createdAt)), 'PPp') : 'recently'}
              </p>
            </div>
            <div className="space-y-2">
              {otherParticipants.map((pid) => {
                const prof = resolveParticipantProfile(pid);
                const msgMs = toEpochMs(infoTarget.createdAt);
                const awaitingServerTimestamp = Boolean(infoTarget._local || infoTarget._awaitingServerTimestamp);
                const readRaw = conversation?.lastRead?.[pid];
                const delivRaw = conversation?.lastDelivered?.[pid];
                const readMs = toEpochMs(readRaw);
                const delivMs = toEpochMs(delivRaw);
                const isRead = (Array.isArray(infoTarget.readBy) && infoTarget.readBy.includes(pid)) || (!awaitingServerTimestamp && readMs > 0 && msgMs > 0 && readMs >= msgMs);
                const isDelivered = isRead || (Array.isArray(infoTarget.deliveredTo) && infoTarget.deliveredTo.includes(pid)) || (!awaitingServerTimestamp && delivMs > 0 && msgMs > 0 && delivMs >= msgMs);
                const readLabel = readMs > 0 ? format(new Date(readMs), 'MMM d, p') : '';
                const delivLabel = delivMs > 0 ? format(new Date(delivMs), 'MMM d, p') : '';
                return (
                  <div key={pid} className={cn('flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs', 'border-arv-line')}>
                    <span className="font-semibold truncate">{prof?.displayName || `user ${String(pid).slice(0, 6)}`}</span>
                    <span className="inline-flex items-center gap-1.5 text-[11px] shrink-0 tabular-nums">
                      {isRead ? (
                        <>
                          <CheckCheck className="w-3.5 h-3.5 text-[var(--arv-info)]" aria-hidden="true" />
                          <span className="text-[var(--arv-info)] font-semibold">Read{readLabel ? ` · ${readLabel}` : ''}</span>
                        </>
                      ) : isDelivered ? (
                        <>
                          <CheckCheck className="w-3.5 h-3.5 opacity-60" aria-hidden="true" />
                          <span className="opacity-75">Delivered{delivLabel ? ` · ${delivLabel}` : ''}</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5 opacity-50" aria-hidden="true" />
                          <span className="opacity-60">Sent</span>
                        </>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Unified Visual Media Gallery Lightbox */}
      {lightboxIndex >= 0 && galleryMedia[lightboxIndex] && (
        <div
          className={cn('fixed inset-0 z-[75] flex flex-col justify-between p-4', blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]' : 'bg-arv-canvas')}
          ref={lightboxDialog.dialogRef} onKeyDown={lightboxDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label="Media lightbox"
          onClick={() => setLightboxMediaId(null)}
        >
          <div className="flex items-center justify-between text-onmedia" onClick={(e) => e.stopPropagation()}>
            <div className="min-w-0">
              <p className="text-sm font-bold truncate">{galleryMedia[lightboxIndex].senderName}</p>
              <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] tabular-nums">{lightboxIndex + 1} / {galleryMedia.length}</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const id = galleryMedia[lightboxIndex].id;
                  setLightboxMediaId(null);
                  jumpToMessage(id);
                }}
                className="min-h-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Jump to message
              </button>
              {sanitizeExternalUrl(galleryMedia[lightboxIndex].url) && (
                <a
                  href={sanitizeExternalUrl(galleryMedia[lightboxIndex].url)}
                  download
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Download media"
                  className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Download className="w-4 h-4" aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setLightboxMediaId(null)}
                aria-label="Close lightbox"
                className="min-w-[44px] min-h-[44px] rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="relative flex-1 flex items-center justify-center min-h-0 my-3" onClick={(e) => e.stopPropagation()}>
            {lightboxIndex > 0 && (
              <button
                type="button"
                onClick={() => setLightboxMediaId(galleryMedia[lightboxIndex - 1].id)}
                aria-label="Previous media"
                className="absolute left-2 z-10 min-w-[44px] min-h-[44px] rounded-full bg-black/60 hover:bg-black/80 text-onmedia flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <ChevronLeft className="w-5 h-5" aria-hidden="true" />
              </button>
            )}
            {galleryMedia[lightboxIndex].isVideo ? (
              <video
                key={galleryMedia[lightboxIndex].url}
                src={galleryMedia[lightboxIndex].url}
                controls
                autoPlay
                className="max-w-full max-h-[78vh] rounded-2xl object-contain"
              />
            ) : (
              <LazyImage
                src={galleryMedia[lightboxIndex].url}
                alt={galleryMedia[lightboxIndex].caption || 'Shared photo'}
                className="max-w-full max-h-[78vh] rounded-2xl object-contain"
              />
            )}
            {lightboxIndex < galleryMedia.length - 1 && (
              <button
                type="button"
                onClick={() => setLightboxMediaId(galleryMedia[lightboxIndex + 1].id)}
                aria-label="Next media"
                className="absolute right-2 z-10 min-w-[44px] min-h-[44px] rounded-full bg-black/60 hover:bg-black/80 text-onmedia flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <ChevronRight className="w-5 h-5" aria-hidden="true" />
              </button>
            )}
          </div>

          {galleryMedia[lightboxIndex].caption && (
            <p className="text-sm text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)] text-center max-w-xl mx-auto" onClick={(e) => e.stopPropagation()}>
              {galleryMedia[lightboxIndex].caption}
            </p>
          )}
        </div>
      )}

      {/* Desktop Drag-and-Drop Attachment Overlay */}
      {isDraggingFiles && (
        <div
          className={cn('fixed inset-0 z-[80] flex flex-col items-center justify-center pointer-events-none border-4 border-dashed border-[var(--arv-brand-violet)] m-3 rounded-3xl', blurEnabled ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_80%,transparent)]' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)]')}
          role="status"
        >
          <UploadCloud className="w-14 h-14 text-[var(--arv-brand-violet)] mb-3 animate-bounce" aria-hidden="true" />
          <p className="text-lg font-bold text-onmedia">Drop files to attach</p>
          <p className="text-xs text-arv-ink-muted mt-1">Photos, videos, audio, or documents</p>
        </div>
      )}
      {/* Clear / Delete chat confirmation modal */}
      {convActionModal && (
        <div
          className={cn('fixed inset-0 z-[75] flex items-end sm:items-center justify-center p-0 sm:p-4', 'arv-media-overlay')}
          ref={convActionDialog.dialogRef} onKeyDown={convActionDialog.handleKeyDown} tabIndex={-1} role="dialog"
          aria-modal="true"
          aria-label={convActionModal === 'clear' ? 'Clear chat history' : 'Delete chat'}
          onClick={() => !runningConvAction && setConvActionModal(null)}
        >
          <div
            className={cn(
              'w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl border p-5 space-y-4',
              'arv-glass-f text-arv-ink'
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-base font-bold">
                {convActionModal === 'clear' ? 'Clear chat history?' : 'Delete chat?'}
              </h3>
              <p className={cn('text-xs leading-relaxed', 'text-arv-ink-muted')}>
                {convActionModal === 'clear'
                  ? 'All messages before this moment will be cleared from your view while keeping this conversation in your inbox.'
                  : 'This clears your chat history and removes this conversation from your inbox. Future messages will start fresh.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={runningConvAction}
                onClick={() => setConvActionModal(null)}
                className={cn(
                  'flex-1 min-h-[44px] rounded-2xl text-sm font-semibold transition-colors disabled:opacity-50',
                  'bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] text-arv-ink'
                )}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={runningConvAction}
                onClick={handleConfirmConversationAction}
                className="flex-1 min-h-[44px] rounded-2xl text-sm font-semibold bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia disabled:opacity-50 transition-colors"
              >
                {runningConvAction
                  ? 'Working…'
                  : convActionModal === 'clear'
                    ? 'Clear chat'
                    : 'Delete chat'}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      <AddGroupMembersModal
        isOpen={showAddMembersModal}
        onClose={() => setShowAddMembersModal(false)}
        conversationId={conversationId}
        currentUserId={uid}
        existingMemberIds={conversation?.participants || []}
        onMembersAdded={(added) => {
          setConversation((prev) => {
            if (!prev) return prev;
            const nextParticipants = Array.from(new Set([...(prev.participants || []), ...added.map((u) => u.uid)]));
            const nextDetails = Array.isArray(prev.participantDetails) ? [...prev.participantDetails] : [];
            added.forEach((u) => {
              if (!nextDetails.some((d) => (d?.id || d?.uid) === u.uid)) {
                nextDetails.push({ id: u.uid, displayName: u.displayName, username: u.username, photoURL: u.photoURL });
              }
            });
            return {
              ...prev,
              participants: nextParticipants,
              participantCount: nextParticipants.length,
              participantDetails: nextDetails,
            };
          });
        }}
      />

    </div>
  );
}

/** Tiny local toast helper (avoids importing sonner at module top for tree-shaking). */
function toastError(message) {
  // Deferred import keeps the initial bundle lean.
  import('sonner').then(({ toast }) => toast.error(message)).catch(logIgnored('src/screens/ChatScreen.jsx:2732'));
}

function toastSuccess(message) {
  import('sonner').then(({ toast }) => toast.success(message)).catch(logIgnored('src/screens/ChatScreen.jsx:2736'));
}
