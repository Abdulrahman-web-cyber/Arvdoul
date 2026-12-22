import { logger as __log } from '../utils/Logger.js';
import { formatNotificationActors } from '../utils/notificationText.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/NotificationsScreen.jsx

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { cn } from '../lib/utils';
import {
  Bell,
  Search,
  SlidersHorizontal,
  CheckCircle2,
  Settings,
  Sparkles,
  X,
  Heart,
  MessageCircle,
  Gift,
  Users,
  AtSign,
  Eye,
  Radio,
  ChevronRight,
  ChevronDown,
  DollarSign,
  RefreshCw,
  Loader2,
  UserCheck,
  UserPlus,
  Trash2,
  Phone,
  PhoneMissed,
  Crown,
} from "lucide-react";
import FollowButton from '../components/profile/FollowButton.jsx';
import ProfileAvatar from '../components/profile/ProfileAvatar.jsx';
import notificationsService from '../services/notificationsService';
import { getUserService } from '../services/userService.js';
import { socialGraphService } from '../services/socialGraphService.js';
import { getStoryService } from '../services/storyService.js';
import { pickDisplayName, resolveActorName } from '../services/profileReadModel';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import logger from '../utils/Logger.js';
import EmptyState from '../design-system/EmptyState.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import Button from '../design-system/Button.jsx';
import { Dialog } from '../components/UI/Dialog.jsx';
import { TopAppLoadingBanner } from '../components/Navigation/RouteProgressBar.jsx';
import { ConnectionsSkeleton, NotificationsSkeleton } from '../components/UI/Skeleton.jsx';
import { readWarmNotifications, writeWarmNotifications } from '../utils/localContentCache.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { LazyImage } from '../components/Shared/LazyImage';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';

const FILTERS = [
  { id: 'All', label: 'All' },
  { id: 'Messages', label: 'Messages', icon: MessageCircle },
  { id: 'Friends', label: 'Friends', icon: Users },
  { id: 'Mentions', label: 'Mentions', icon: AtSign },
  { id: 'Stories', label: 'Vibes', icon: Sparkles },
  { id: 'Coins', label: 'Coins', icon: DollarSign },
  { id: 'Live', label: 'Live', icon: Radio },
  { id: 'System', label: 'System', icon: Settings },
];

const NOTIFICATION_TYPE_ALIASES = {
  like: 'post_like',
  gift: 'coin_gift',
  gift_received: 'coin_gift',
  coins_earned: 'coin_gift',
  coin_reward: 'coin_gift',
  live_started: 'live_stream',
};
const normalizeNotificationType = (type) => NOTIFICATION_TYPE_ALIASES[type] || type || 'system';

const SYSTEM_NOTIFICATION_TYPES = new Set([
  'system', 'system_alert', 'maintenance', 'policy_update', 'security_alert',
  'verification', 'new_feature', 'reminder', 'level_up', 'badge_earned',
  'milestone_reached', 'achievement_unlocked', 'trending', 'daily_streak',
  'royal_promotion', 'royalty_promotion', 'royalty_demotion', 'royal_announcement',
  'popularity_promotion', 'post_approved', 'post_denied', 'creator_request',
  'event_invite', 'poll_ending', 'promotional', 'digest',
]);

export default function NotificationsScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading: authLoading } = useAuth();
  const { theme } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const isDark = theme !== 'light';

  const [mainTab, setMainTab] = useState(() => {
    const params = new URLSearchParams(location.search);
    return params.get('tab') === 'network' ? 'network' : 'alerts';
  });
  const [networkTab, setNetworkTab] = useState(() => {
    const params = new URLSearchParams(location.search);
    return params.get('networkTab') === 'follow_requests' ? 'followRequests' : 'requests';
  });

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('tab') === 'network') {
      setMainTab('network');
      if (params.get('networkTab') === 'follow_requests') setNetworkTab('followRequests');
    }
  }, [location.search]);

  const uidSeed = (() => {
    if (user?.uid) return user.uid;
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid') || null) : null;
    } catch {
      return null;
    }
  })();

  const [initialWarmNotifs] = useState(() => (uidSeed ? readWarmNotifications(uidSeed) : null));
  const hasWarmNotifs = Array.isArray(initialWarmNotifs?.notifications) && initialWarmNotifs.notifications.length > 0;
  const [followers, setFollowers] = useState([]);
  const [following, setFollowing] = useState([]);
  const [followStates, setFollowStates] = useState({});
  const [requests, setRequests] = useState(() => (
    Array.isArray(initialWarmNotifs?.requests) ? initialWarmNotifs.requests : []
  ));
  const [requestsLoaded, setRequestsLoaded] = useState(() => Boolean(initialWarmNotifs));
  const [followRequests, setFollowRequests] = useState(() => (
    Array.isArray(initialWarmNotifs?.followRequests) ? initialWarmNotifs.followRequests : []
  ));
  const [followRequestsLoaded, setFollowRequestsLoaded] = useState(() => Boolean(initialWarmNotifs));
  const [pendingFollowRequestAction, setPendingFollowRequestAction] = useState(null);
  const [followRequestActions, setFollowRequestActions] = useState({});
  const [recommended, setRecommended] = useState([]);
  const [networkLoading, setNetworkLoading] = useState(false);
  const [networkError, setNetworkError] = useState(null);
  const [pendingNetworkAction, setPendingNetworkAction] = useState(null);

  const [activeFilter, setActiveFilter] = useState('All');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [networkActionState, setNetworkActionState] = useState({});
  const [notifications, setNotifications] = useState(() => (
    Array.isArray(initialWarmNotifs?.notifications) ? initialWarmNotifs.notifications : []
  ));
  const [notificationsLoading, setNotificationsLoading] = useState(() => !hasWarmNotifs);
  const [notificationsResolved, setNotificationsResolved] = useState(() => hasWarmNotifs);
  const [notificationsError, setNotificationsError] = useState(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const [olderCursor, setOlderCursor] = useState(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const formatNotificationRef = useRef(null);

  useEffect(() => {
    if (user?.uid && (notificationsResolved || notifications.length > 0 || requests.length > 0 || followRequests.length > 0)) {
      writeWarmNotifications(user.uid, { notifications, requests, followRequests });
    }
  }, [user?.uid, notificationsResolved, notifications, requests, followRequests]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [showFilterDropdown, setShowFilterDropdown] = useState(false);
  const [friendActions, setFriendActions] = useState({});
  const [expandedSections, setExpandedSections] = useState({
    Now: true,
    Today: true,
    Yesterday: true,
    Earlier: false,
  });
  const [earlierManuallyToggled, setEarlierManuallyToggled] = useState(false);
  const [giftModal, setGiftModal] = useState(null);
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const vibeRingCheckedRef = useRef(new Set());
  const [pushStatus, setPushStatus] = useState(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'unsupported';
  });
  const [requestingPush, setRequestingPush] = useState(false);
  const [dismissPushBanner, setDismissPushBanner] = useState(false);

  const pendingReqSeqRef = useRef(0);
  const networkSeqRef = useRef(0);
  const initialMainTabRef = useRef(mainTab);
  const lastNetworkLoadedAtRef = useRef({ uid: null, ts: 0 });
  const lastPendingReqLoadedAtRef = useRef({ uid: null, ts: 0 });

  const prevUidRef = useRef(user?.uid || null);
  useEffect(() => {
    setPendingNetworkAction(null);
    setPendingFollowRequestAction(null);
    lastNetworkLoadedAtRef.current = { uid: null, ts: 0 };
    lastPendingReqLoadedAtRef.current = { uid: null, ts: 0 };
    if (prevUidRef.current !== (user?.uid || null)) {
      prevUidRef.current = user?.uid || null;
      const nextWarm = user?.uid ? readWarmNotifications(user.uid) : null;
      const hasNextWarmNotifs = Array.isArray(nextWarm?.notifications) && nextWarm.notifications.length > 0;
      setNotifications(Array.isArray(nextWarm?.notifications) ? nextWarm.notifications : []);
      setRequests(Array.isArray(nextWarm?.requests) ? nextWarm.requests : []);
      setFollowRequests(Array.isArray(nextWarm?.followRequests) ? nextWarm.followRequests : []);
      setRequestsLoaded(Boolean(nextWarm));
      setFollowRequestsLoaded(Boolean(nextWarm));
      setNotificationsLoading(!hasNextWarmNotifs);
      setNotificationsResolved(hasNextWarmNotifs);
      setNotificationsError(null);
      setOlderCursor(null);
      setHasOlder(false);
      setLoadingOlder(false);
      setFriendActions({});
      setFollowRequestActions({});
    }
  }, [user?.uid]);

  // Preload pending friend + follow request lists on mount so the "Network & Friends"
  // badge count is accurate before switching tabs.
  const loadPendingRequestsOnly = useCallback(async () => {
    const seq = ++pendingReqSeqRef.current;
    const targetUid = user?.uid || null;
    if (!targetUid) {
      setRequests([]);
      setFollowRequests([]);
      return;
    }
    try {
      const svc = getUserService();
      const [r, fr] = await Promise.allSettled([
        svc.getFriendRequests(targetUid, 'received'),
        typeof svc.getFollowRequests === 'function' ? svc.getFollowRequests(targetUid) : Promise.resolve({ requests: [] }),
      ]);
      if (seq !== pendingReqSeqRef.current) return;
      if (r.status === 'fulfilled') {
        setRequests(Array.isArray(r.value) ? r.value : r.value?.requests || []);
        setRequestsLoaded(true);
      }
      if (fr.status === 'fulfilled') {
        setFollowRequests(fr.value?.requests || []);
        setFollowRequestsLoaded(true);
      }
      if (r.status === 'fulfilled' || fr.status === 'fulfilled') {
        lastPendingReqLoadedAtRef.current = { uid: targetUid, ts: Date.now() };
      }
    } catch (error) { logIgnored('src/screens/NotificationsScreen.jsx:249')(error);
      // Non-fatal: full loadNetwork handles error surface on tab open.
    }
  }, [user?.uid]);

  useEffect(() => {
    if (initialMainTabRef.current !== 'network') {
      loadPendingRequestsOnly();
    } else {
      initialMainTabRef.current = null;
    }
    const onReqChange = (event) => {
      const detail = event?.detail;
      if (detail?.requestId && detail?.action) {
        setNotifications((prev) => {
          const matchedIds = prev
            .filter((n) => n.type === 'friend_request' && (n.requestId === detail.requestId || n.id === detail.requestId))
            .map((n) => n.id);
          if (matchedIds.length) {
            setFriendActions((fa) => {
              const next = { ...fa };
              matchedIds.forEach((id) => { next[id] = detail.action; });
              return next;
            });
          }
          return prev.map((n) => (
            n.requestId === detail.requestId || n.id === detail.requestId ? { ...n, unread: false } : n
          ));
        });
      }
      loadPendingRequestsOnly();
    };
    const onAuthorHidden = (event) => {
      const detail = event?.detail || {};
      const targetId = detail.targetId;
      if (!targetId) return;
      if (detail.action === 'block' || detail.action === 'mute') {
        // Both a block and a mute are read through the same hidden-author set,
        // so the inbox and every network list must drop the author.
        setNotifications((prev) => prev.filter((n) => n.user?.id !== targetId));
        setRequests((prev) => prev.filter((r) => r.fromUserId !== targetId));
        setFollowRequests((prev) => prev.filter((r) => r.fromUserId !== targetId));
        setFollowers((prev) => prev.filter((u) => (u.id || u.uid) !== targetId));
        setFollowing((prev) => prev.filter((u) => (u.id || u.uid) !== targetId));
        setRecommended((prev) => prev.filter((u) => (u.id || u.uid) !== targetId));
      } else if (detail.action === 'unblock' || detail.action === 'unmute') {
        loadPendingRequestsOnly();
      }
    };
    const onFollowChanged = (event) => {
      const detail = event?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      const targetId = detail.targetUserId;
      const isFollowing = detail.followState === 'following';
      const requestStatus = detail.followState === 'requested' ? 'pending' : null;
      setFollowStates((prev) => ({
        ...prev,
        [targetId]: {
          ...(prev[targetId] || {}),
          isFollowing,
          requestStatus,
          isMutualFriend: isFollowing ? Boolean(prev[targetId]?.isFollower) : false,
        },
      }));
      setFollowers((prev) => prev.map((u) => ((u.id || u.uid) === targetId
        ? { ...u, isFollowing, requestStatus, isMutualFriend: isFollowing }
        : u)));
      setRecommended((prev) => prev.map((u) => ((u.id || u.uid) === targetId
        ? { ...u, isFollowing, requestStatus }
        : u)));
      if (!isFollowing) {
        setFollowing((prev) => prev.filter((u) => (u.id || u.uid) !== targetId));
      }
    };
    window.addEventListener('arvdoul:friend-request-changed', onReqChange);
    window.addEventListener('arvdoul:follow-request-changed', onReqChange);
    window.addEventListener('arvdoul:author_hidden', onAuthorHidden);
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    return () => {
      window.removeEventListener('arvdoul:friend-request-changed', onReqChange);
      window.removeEventListener('arvdoul:follow-request-changed', onReqChange);
      window.removeEventListener('arvdoul:author_hidden', onAuthorHidden);
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
    };
  }, [loadPendingRequestsOnly]);

  const loadNetwork = useCallback(async (force = false) => {
    const targetUid = user?.uid || null;
    const now = Date.now();
    if (
      !force &&
      targetUid &&
      lastNetworkLoadedAtRef.current.uid === targetUid &&
      now - lastNetworkLoadedAtRef.current.ts < 30000
    ) {
      return;
    }
    const seq = ++networkSeqRef.current;
    if (!lastNetworkLoadedAtRef.current.ts || lastNetworkLoadedAtRef.current.uid !== targetUid) {
      setNetworkLoading(true);
    }
    setNetworkError(null);
    try {
      if (!targetUid) {
        setRecommended([]);
        setFollowers([]);
        setFollowing([]);
        setFollowStates({});
        setRequests([]);
        setFollowRequests([]);
        return;
      }

      const hasFreshPending =
        !force &&
        lastPendingReqLoadedAtRef.current.uid === targetUid &&
        Date.now() - lastPendingReqLoadedAtRef.current.ts < 15000;

      const svc = getUserService();
      const [f, g, r, fr, recSettled] = await Promise.allSettled([
        svc.getFollowers(targetUid, { limit: 50 }),
        svc.getFollowing(targetUid, { limit: 50 }),
        hasFreshPending ? Promise.resolve(null) : svc.getFriendRequests(targetUid, 'received'),
        hasFreshPending
          ? Promise.resolve(null)
          : (typeof svc.getFollowRequests === 'function' ? svc.getFollowRequests(targetUid) : Promise.resolve({ requests: [] })),
        typeof svc.getFriendRecommendations === 'function'
          ? svc.getFriendRecommendations(targetUid, 6)
          : Promise.resolve({ success: false, recommendations: [] }),
      ]);
      if (seq !== networkSeqRef.current) return;
      if (
        f.status === 'rejected' &&
        g.status === 'rejected' &&
        (!hasFreshPending && r.status === 'rejected' && fr.status === 'rejected')
      ) {
        throw new Error('Could not reach your network right now. Please try again.');
      }
      const recResult = recSettled.status === 'fulfilled' ? recSettled.value : { recommendations: [] };
      const recList = recResult?.recommendations || [];
      setRecommended(recList);
      const followerList = f.status === 'fulfilled' ? f.value.followers || [] : [];
      const followingList = g.status === 'fulfilled' ? g.value.following || [] : [];
      setFollowers(followerList);
      setFollowing(followingList);

      const preHydrated = {};
      const missingStateIds = [];
      for (const row of [...followerList, ...followingList, ...recList]) {
        const uid = row?.id || row?.uid;
        if (!uid || uid === targetUid) continue;
        if (typeof row.isFollowing === 'boolean') {
          preHydrated[uid] = {
            isFollowing: Boolean(row.isFollowing),
            isFollower: Boolean(row.isFollower),
            isMutualFriend: Boolean(row.isMutualFriend),
            requestStatus: row.requestStatus ?? null,
          };
        } else if (!preHydrated[uid]) {
          missingStateIds.push(uid);
        }
      }
      const stateIds = [...new Set(missingStateIds)];
      if (stateIds.length) {
        try {
          const states = await svc.getFollowStates(user.uid, stateIds);
          if (seq !== networkSeqRef.current) return;
          states.forEach((v, k) => { preHydrated[k] = v; });
        } catch (e) {
          if (seq === networkSeqRef.current) {
            __log.warn('[Notifications] follow-state hydration failed', e?.message);
          }
        }
      }
      setFollowStates(preHydrated);

      if (!hasFreshPending) {
        if (r.status === 'fulfilled' && r.value !== null) {
          setRequests(Array.isArray(r.value) ? r.value : r.value.requests || []);
          setRequestsLoaded(true);
        } else if (r.status === 'rejected') {
          setRequests([]);
        }

        const rawFollowRequests = fr.status === 'fulfilled' && fr.value !== null ? (fr.value?.requests || []) : [];
        if (fr.status === 'fulfilled' && fr.value !== null) {
          setFollowRequests(rawFollowRequests);
          setFollowRequestsLoaded(true);
          lastPendingReqLoadedAtRef.current = { uid: targetUid, ts: Date.now() };
          const unhydratedFollowIds = rawFollowRequests
            .filter((item) => !item?.peerProfile && !item?.fromUser && item?.fromUserId)
            .map((item) => item.fromUserId);
          if (unhydratedFollowIds.length) {
            try {
              const profiles = await socialGraphService.hydrateProfiles(
                unhydratedFollowIds,
                { viewerId: targetUid }
              );
              if (seq !== networkSeqRef.current) return;
              const byId = new Map(profiles.map((p) => [p.uid || p.id, p]));
              setFollowRequests(rawFollowRequests.map((item) => ({
                ...item,
                fromUser: item.fromUser || byId.get(item.fromUserId) || null,
              })));
            } catch (err) {
              if (seq === networkSeqRef.current) {
                __log.warn('[Notifications] follow-request profile hydration failed', err?.message);
              }
            }
          }
        }
      }
      if (seq === networkSeqRef.current && targetUid) {
        lastNetworkLoadedAtRef.current = { uid: targetUid, ts: Date.now() };
      }
    } catch (err) {
      if (seq !== networkSeqRef.current) return;
      setNetworkError(err?.message || 'Could not load your network.');
      setRecommended([]);
    } finally {
      if (seq === networkSeqRef.current) {
        setNetworkLoading(false);
      }
    }
  }, [user?.uid]);

  useEffect(() => {
    if (mainTab === 'network') {
      loadNetwork(false);
    }
  }, [mainTab, loadNetwork]);

  useEffect(() => {
    if (!networkLoading && networkTab === 'followRequests' && followRequests.length === 0) {
      setNetworkTab('requests');
    }
  }, [networkLoading, networkTab, followRequests.length]);

  const handleNetworkRequest = async (requestId, accept) => {
    if (!user?.uid || pendingNetworkAction) return;
    setPendingNetworkAction(requestId);
    try {
      const svc = getUserService();
      if (accept) {
        await svc.acceptFriendRequest(requestId, user.uid);
        toast.success('Friend request accepted');
      } else {
        await svc.declineFriendRequest(requestId, user.uid);
        toast.success('Friend request declined');
      }
      const actionLabel = accept ? 'accepted' : 'declined';
      setRequests((prev) => prev.filter((r) => (r.id || r.requestId) !== requestId));
      const matchedUnreadIds = [];
      setNotifications((prev) => {
        const matchedIds = [];
        const next = prev.map((n) => {
          const altRid = n.user?.id && user?.uid ? `${n.user.id}_${user.uid}` : null;
          if (n.requestId === requestId || n.id === requestId || altRid === requestId) {
            matchedIds.push(n.id);
            if (n.unread) matchedUnreadIds.push(n.id);
            return { ...n, unread: false };
          }
          return n;
        });
        if (matchedIds.length) {
          setFriendActions((fa) => {
            const updated = { ...fa };
            matchedIds.forEach((id) => { updated[id] = actionLabel; });
            return updated;
          });
        }
        return next;
      });
      matchedUnreadIds.forEach((nid) => {
        // A swallowed failure left the row visually read while the sharded
        // unread counter never moved, so the badge stayed one higher forever.
        notificationsService.markNotificationAsRead(nid, user.uid).catch((err) => {
          logger.warn('[Notifications] mark-read after friend request failed', { nid, error: err?.message });
          setNotifications((prev) => prev.map((n) => (n.id === nid ? { ...n, unread: true } : n)));
        });
      });
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { requestId, action: actionLabel },
      }));
      await loadNetwork(true);
    } catch (err) {
      const msg = err?.message || 'Could not update the friend request.';
      if (/already processed/i.test(msg)) {
        setRequests((prev) => prev.filter((r) => (r.id || r.requestId) !== requestId));
        toast.info('This friend request was already processed');
      } else {
        toast.error(msg);
      }
    } finally {
      setPendingNetworkAction(null);
    }
  };

  const handleFollowRequestAction = async (request, accept) => {
    if (!user?.uid || pendingFollowRequestAction) return;
    setPendingFollowRequestAction(request.id);
    try {
      const svc = getUserService();
      if (accept) {
        await svc.approveFollowRequest(request.id, user.uid);
        toast.success('Follow request accepted');
      } else {
        await svc.declineFollowRequest(request.id, user.uid);
        toast.info('Follow request declined');
      }
      setFollowRequests((prev) => prev.filter((r) => r.id !== request.id));
      window.dispatchEvent(new CustomEvent('arvdoul:follow-request-changed'));
      if (accept) {
        await loadNetwork(true);
      }
    } catch (err) {
      toast.error(err?.message || 'Could not process the follow request.');
    } finally {
      setPendingFollowRequestAction(null);
    }
  };

  const handleFollowRequestFromAlert = async (notifId, accept, targetUser, requestId) => {
    const fallbackSender = targetUser?.id || targetUser?.uid;
    const rid = requestId || (fallbackSender && user?.uid ? `${fallbackSender}_${user.uid}` : null);
    if (!user?.uid || !rid || followRequestActions[notifId]) return;
    const actionLabel = accept ? 'accepted' : 'declined';
    setFollowRequestActions((prev) => ({ ...prev, [notifId]: actionLabel }));
    try {
      const svc = getUserService();
      if (accept) {
        await svc.approveFollowRequest(rid, user.uid);
        toast.success(`Approved ${targetUser?.name || 'follow'} request`);
      } else {
        await svc.declineFollowRequest(rid, user.uid);
        toast.info(`Declined follow request from ${targetUser?.name || 'this account'}`);
      }
      setFollowRequests((prev) => prev.filter((r) => r.id !== rid));
      window.dispatchEvent(new CustomEvent('arvdoul:follow-request-changed'));
      handleMarkRead(notifId);
      if (accept) {
        loadNetwork(true).catch(logIgnored('src/screens/NotificationsScreen.jsx:448'));
      }
    } catch (err) {
      const msg = err?.message || 'Could not process the follow request.';
      if (/already processed|not found/i.test(msg)) {
        setFollowRequests((prev) => prev.filter((r) => r.id !== rid));
        handleMarkRead(notifId);
        toast.info('This follow request was already processed');
      } else {
        setFollowRequestActions((prev) => {
          const next = { ...prev };
          delete next[notifId];
          return next;
        });
        toast.error(msg);
      }
    }
  };

  const handleConnectUser = async (targetUser) => {
    const targetId = targetUser.id || targetUser.uid;
    if (!targetId) return;
    if (!user?.uid) {
      navigate(`/profile/${targetId}`);
      return;
    }
    const label = pickDisplayName([targetUser.displayName, targetUser.username], { fallback: 'this user' });
    setNetworkActionState((prev) => ({ ...prev, [targetId]: 'loading' }));
    try {
      const svc = getUserService();
      const res = await svc.sendFriendRequest(user.uid, targetId);
      if (res?.alreadyFriends) {
        setNetworkActionState((prev) => ({ ...prev, [targetId]: 'following' }));
        toast.info(`Already connected with ${label}`);
      } else {
        setNetworkActionState((prev) => ({ ...prev, [targetId]: 'requested' }));
        toast.success(`Friend request sent to ${label}`);
      }
    } catch (err) {
      const msg = err?.message || '';
      if (/block|too many|rate limit|not signed in/i.test(msg)) {
        setNetworkActionState((prev) => ({ ...prev, [targetId]: 'idle' }));
        toast.error(msg || `Could not connect with ${label}`);
        return;
      }
      try {
        const svc = getUserService();
        const result = await svc.followUser(user.uid, targetId);
        if (result?.requested || result?.requestStatus === 'pending') {
          setNetworkActionState((prev) => ({ ...prev, [targetId]: 'requested' }));
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: user.uid, targetUserId: targetId, followState: 'requested' },
          }));
          toast.success('Follow request sent');
        } else {
          setNetworkActionState((prev) => ({ ...prev, [targetId]: 'following' }));
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: user.uid, targetUserId: targetId, followState: 'following' },
          }));
          toast.success(`Now following ${label}`);
        }
      } catch (followErr) {
        setNetworkActionState((prev) => ({ ...prev, [targetId]: 'idle' }));
        toast.error(followErr?.message || `Could not connect with ${label}`);
      }
    }
  };

  const handleToggleFollow = async (targetUser, isCurrentlyFollowing) => {
    const targetId = targetUser.id || targetUser.uid;
    if (!targetId || !user?.uid || networkActionState[targetId] === 'loading') return;
    const label = pickDisplayName([targetUser.displayName, targetUser.username], { fallback: 'this user' });
    const prevStatus = followStates[targetId] || null;
    const isFollower = Boolean(prevStatus?.isFollower || followers.some((u) => (u.id || u.uid) === targetId));
    const prevFollowing = following;
    const prevFollowers = followers;

    setNetworkActionState((prev) => ({ ...prev, [targetId]: 'loading' }));
    if (isCurrentlyFollowing) {
      setFollowing((prev) => prev.filter((u) => (u.id || u.uid) !== targetId));
      setFollowers((prev) => prev.map((u) => ((u.id || u.uid) === targetId ? { ...u, isFollowing: false, isMutualFriend: false } : u)));
      setFollowStates((prev) => ({
        ...prev,
        [targetId]: { ...(prev[targetId] || {}), isFollowing: false, isMutualFriend: false, isFollower, requestStatus: null },
      }));
    } else {
      setFollowing((prev) => (prev.some((u) => (u.id || u.uid) === targetId) ? prev : [...prev, targetUser]));
      setFollowers((prev) => prev.map((u) => ((u.id || u.uid) === targetId ? { ...u, isFollowing: true, isMutualFriend: true } : u)));
      setFollowStates((prev) => ({
        ...prev,
        [targetId]: { ...(prev[targetId] || {}), isFollowing: true, isMutualFriend: isFollower, isFollower, requestStatus: null },
      }));
    }
    try {
      const svc = getUserService();
      if (isCurrentlyFollowing) {
        await svc.unfollowUser(user.uid, targetId);
        window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
          detail: {
            actorUserId: user.uid,
            targetUserId: targetId,
            followState: isFollower ? 'follow_back' : 'none',
            isFollower,
          },
        }));
        toast.info(`Unfollowed ${label}`);
      } else {
        const result = await svc.followUser(user.uid, targetId);
        if (result?.requested || result?.requestStatus === 'pending') {
          setFollowing(prevFollowing);
          setFollowers(prevFollowers);
          setFollowStates((prev) => ({
            ...prev,
            [targetId]: { ...(prev[targetId] || {}), isFollowing: false, isMutualFriend: false, isFollower, requestStatus: 'pending' },
          }));
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: user.uid, targetUserId: targetId, followState: 'requested', isFollower },
          }));
          toast.success('Follow request sent');
        } else {
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: user.uid, targetUserId: targetId, followState: 'following', isFollower },
          }));
          toast.success(`Following ${label}`);
        }
      }
    } catch (err) {
      setFollowing(prevFollowing);
      setFollowers(prevFollowers);
      setFollowStates((prev) => ({ ...prev, [targetId]: prevStatus }));
      toast.error(err?.message || 'Action failed. Please try again.');
    } finally {
      setNetworkActionState((prev) => ({ ...prev, [targetId]: null }));
    }
  };

  const handleCancelFollowRequest = async (targetId) => {
    if (!targetId || !user?.uid || networkActionState[targetId] === 'loading') return;
    const isFollower = Boolean(followStates[targetId]?.isFollower || followers.some((u) => (u.id || u.uid) === targetId));
    setNetworkActionState((prev) => ({ ...prev, [targetId]: 'loading' }));
    try {
      await getUserService().cancelFollowRequest(user.uid, targetId);
      setFollowStates((prev) => ({ ...prev, [targetId]: { isFollowing: false, isFollower, requestStatus: null } }));
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: {
          actorUserId: user.uid,
          targetUserId: targetId,
          followState: isFollower ? 'follow_back' : 'none',
          isFollower,
        },
      }));
      toast.info('Follow request withdrawn');
    } catch {
      toast.error('Could not withdraw the request. Please try again.');
    } finally {
      setNetworkActionState((prev) => ({ ...prev, [targetId]: null }));
    }
  };

  const handleEnablePush = async () => {
    if (!user?.uid) {
      toast.error("Please sign in to enable push notifications");
      return;
    }
    setRequestingPush(true);
    try {
      const res = await notificationsService.requestPushPermission(user.uid);
      if (res?.success || Notification.permission === 'granted') {
        setPushStatus('granted');
        toast.success(
          res?.tokenUnavailable
            ? 'In-app & browser alerts enabled. Background device push activates once web push keys are configured.'
            : 'Push notifications enabled'
        );
      } else {
        setPushStatus(Notification.permission);
        toast.info('Push notification permission was not granted.');
      }
    } catch (err) {
      __log.error(err);
      toast.error("Could not enable push notifications: " + (err.message || "Unknown error"));
    } finally {
      setRequestingPush(false);
    }
  };

  useEffect(() => {
    if (!user?.uid) {
      if (!authLoading) {
        setNotificationsLoading(false);
        setNotificationsResolved(true);
      }
      return;
    }
    let unsub;
    let cancelled = false;
    let fallbackRunning = false;

    const getFallbackNotificationMessage = (routedType, fn) => {
      if (routedType === 'post_like') return 'liked your post';
      if (routedType === 'comment') return 'commented on your post';
      if (routedType === 'reply') return 'replied to your comment';
      if (routedType === 'follow') return 'started following you';
      if (routedType === 'follow_request') return 'requested to follow you';
      if (routedType === 'follow_accepted') return 'accepted your follow request';
      if (routedType === 'friend_request') return 'sent you a friend request';
      if (routedType === 'friend_accepted') return 'accepted your friend request';
      if (routedType === 'mention' || routedType === 'channel_mention') return 'mentioned you';
      if (routedType === 'coin_gift' || routedType === 'live_gift') return 'sent you a gift';
      if (routedType === 'message' || routedType === 'group_message' || routedType === 'message_request') return 'sent you a message';
      if (routedType === 'story_reply' || routedType === 'vibe_reply') return 'replied to your vibe';
      if (routedType === 'vibe_reaction') return 'reacted to your vibe';
      if (routedType === 'missed_call') return 'missed call';
      if (routedType === 'incoming_call' || routedType === 'voice_call' || routedType === 'video_call') return 'called you';
      if (routedType === 'tip' || routedType === 'tip_received') return 'sent you a tip';
      return fn.title || 'New activity';
    };

    const formatNotification = (fn, idx) => {
      const rawCreatedAt = fn.createdAt;
      const createdAt = fn.createdAt?.toDate?.()
        || (typeof rawCreatedAt?.seconds === 'number' ? new Date(rawCreatedAt.seconds * 1000) : null)
        || (typeof rawCreatedAt?._seconds === 'number' ? new Date(rawCreatedAt._seconds * 1000) : null)
        || (rawCreatedAt ? new Date(rawCreatedAt) : null);
      const createdAtMs = createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.getTime() : 0;
      const ts = createdAt && !Number.isNaN(createdAt.getTime())
        ? createdAt.toLocaleString()
        : (fn.timestamp ? String(fn.timestamp) : '');
      const type = normalizeNotificationType(fn.type);
      const isStoryOrConversationReply = fn.type === 'reply' &&
        Boolean(fn.metadata?.storyId || fn.metadata?.vibeId || fn.metadata?.conversationId) &&
        !fn.metadata?.postId && !fn.metadata?.videoId;
      const routedType = isStoryOrConversationReply ? 'story_reply' : type;
      const category = (
        routedType === 'message' ||
        routedType === 'group_message' ||
        routedType === 'message_request' ||
        routedType === 'story_reply' ||
        routedType === 'vibe_reply' ||
        routedType === 'voice_call' ||
        routedType === 'video_call' ||
        routedType === 'incoming_call' ||
        routedType === 'missed_call'
      ) ? 'Messages'
        : routedType?.includes('friend') ? 'Friends'
          : (routedType === 'mention' || routedType === 'channel_mention') ? 'Mentions'
            : (routedType === 'live_stream' || routedType === 'live_gift' || routedType === 'live_started') ? 'Live'
              : (
                routedType === 'coin_gift' ||
                routedType === 'tip' ||
                routedType === 'tip_received' ||
                routedType === 'payment_received' ||
                routedType === 'withdrawal_approved' ||
                routedType === 'creator_payout' ||
                routedType === 'ad_revenue' ||
                routedType === 'post_monetized' ||
                routedType === 'subscription_renewal'
              ) ? 'Coins'
                : routedType?.includes('story') || routedType?.includes('vibe_') ? 'Stories'
                  : SYSTEM_NOTIFICATION_TYPES.has(type) ? 'System'
                    : 'All';
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const startOfYesterday = new Date(startOfToday);
      startOfYesterday.setDate(startOfYesterday.getDate() - 1);
      const timeGroup = !createdAtMs
        ? 'Earlier'
        : Date.now() - createdAtMs < 3600000
          ? 'Now'
          : createdAtMs >= startOfToday.getTime()
            ? 'Today'
            : createdAtMs >= startOfYesterday.getTime()
              ? 'Yesterday'
              : 'Earlier';
      const senderId = fn.senderId || fn.metadata?.fromUserId || null;
      const rawSenderName = fn.senderName || fn.metadata?.senderName || '';
      const resolvedName = rawSenderName || (senderId ? resolveActorName([rawSenderName], senderId) : (fn.title || 'Arvdoul'));
      return {
        id: fn.id || `fn-${idx}`,
        category,
        type: routedType,
        timeGroup,
        needsSenderHydration: Boolean(senderId && !rawSenderName),
        user: {
          id: senderId,
          name: resolvedName,
          username: fn.senderUsername || '',
          avatar: getSafeAvatarUrl(fn.senderAvatar, rawSenderName || resolvedName, senderId),
          verified: !!fn.senderVerified,
        },
        // An aggregated row ("Alice and 3 others liked your post") is composed
        // from the stored actor list; the server message describes only the
        // first actor, which is wrong once a second person joins the row.
        message: formatNotificationActors(fn)
          || fn.body
          || fn.message
          || getFallbackNotificationMessage(routedType, fn),
        requestId:
          fn.metadata?.requestId ||
          (senderId && user?.uid
            ? `${senderId}_${user.uid}`
            : null),
        postId: fn.metadata?.postId || null,
        commentId: fn.metadata?.commentId || null,
        commentQuote: fn.metadata?.commentQuote || fn.commentQuote || fn.metadata?.preview || null,
        targetType: fn.metadata?.targetType || null,
        videoId: fn.metadata?.videoId || null,
        storyId: fn.metadata?.storyId || fn.metadata?.vibeId || null,
        eventId: fn.metadata?.eventId || null,
        actionUrl: fn.actionUrl || fn.metadata?.actionUrl || null,
        conversationId: fn.metadata?.conversationId || null,
        callId: fn.metadata?.callId || null,
        communityId: fn.metadata?.communityId || null,
        channelId: fn.metadata?.channelId || null,
        amount: fn.metadata?.cost ?? fn.metadata?.amount ?? null,
        giftType: fn.metadata?.giftType || null,
        timestamp: ts,
        createdAtMs,
        unread: !fn.read,
      };
    };
    formatNotificationRef.current = formatNotification;
    const mergeNotifications = (incoming, snapshotIdSet = null) => {
      setNotifications((prev) => {
        const byId = new Map();
        prev.forEach((n) => {
          if (!snapshotIdSet || snapshotIdSet.has(n.id)) {
            byId.set(n.id, n);
          }
        });
        for (const n of incoming) byId.set(n.id, { ...byId.get(n.id), ...n });
        return Array.from(byId.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      });
    };

    const runOneShotFallback = async (reasonError = null) => {
      if (cancelled || fallbackRunning) return;
      fallbackRunning = true;
      try {
        const res = await notificationsService.getUserNotifications(user.uid, { cacheFirst: false, limit: 50 });
        if (cancelled) return;
        const list = Array.isArray(res?.notifications) ? res.notifications : [];
        if (list.length > 0) {
          const formatted = list.map(formatNotification);
          mergeNotifications(formatted, new Set(formatted.map((n) => n.id)));
        } else if (!res?.cursorExpired) {
          setNotifications([]);
        }
        setOlderCursor(res?.nextCursor || null);
        setHasOlder(Boolean(res?.hasMore));
        setNotificationsError(null);
        setNotificationsLoading(false);
        setNotificationsResolved(true);
      } catch (fallbackErr) {
        if (cancelled) return;
        const rawErr = String(reasonError || fallbackErr?.message || '');
        const cleanErr = /requires an index|failed-precondition/i.test(rawErr)
          ? 'Loading notifications is taking a moment. Please retry.'
          : (rawErr || 'Could not load notifications.');
        setNotificationsError(cleanErr);
        setNotificationsLoading(false);
        setNotificationsResolved(true);
      } finally {
        fallbackRunning = false;
      }
    };

    const safetyTimer = setTimeout(() => {
      if (cancelled || initialSnapDone) return;
      runOneShotFallback('Taking longer than expected to reach notifications. Retry or check connection.');
    }, 2400);
    let initialSnapDone = false;
    try {
      unsub = notificationsService.subscribeToUserNotifications(user.uid, (payload) => {
        clearTimeout(safetyTimer);
        if (payload?.type === 'error') {
          const rawErr = String(payload.error || '');
          runOneShotFallback(rawErr);
          return;
        }
        const removedIds = Array.isArray(payload?.removed) ? payload.removed : [];
        const addedItems = Array.isArray(payload?.added) ? payload.added : [];
        const raw = Array.isArray(payload)
          ? payload
          : [...addedItems, ...(payload?.modified || [])];
        const snapshotIdSet = payload?.isFirstSnapshot && Array.isArray(payload?.snapshotIds)
          ? new Set(payload.snapshotIds)
          : null;
        setNotificationsError(null);
        setNotificationsLoading(false);
        setNotificationsResolved(true);
        if (payload?.isFirstSnapshot) {
          setOlderCursor(payload?.nextCursor || null);
          setHasOlder(Boolean(payload?.hasMore));
        }
        if (removedIds.length > 0) {
          const removedSet = new Set(removedIds);
          setNotifications((prev) => prev.filter((n) => !removedSet.has(n.id)));
        }
        initialSnapDone = true;
        if (raw.length === 0) {
          if (snapshotIdSet && snapshotIdSet.size === 0) {
            setNotifications([]);
          }
          return;
        }
        mergeNotifications(raw.map(formatNotification), snapshotIdSet);
      });
    } catch (err) {
      clearTimeout(safetyTimer);
      logger.warn('Notifications stream warning:', { error: err?.message });
      runOneShotFallback(err?.message);
    }
    return () => {
      cancelled = true;
      clearTimeout(safetyTimer);
      if (typeof unsub === 'function') unsub();
    };
  }, [user?.uid, authLoading, streamNonce]);

  const hydratedSenderProfilesRef = useRef(new Set());
  useEffect(() => {
    hydratedSenderProfilesRef.current = new Set();
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid || !notifications.length) return;
    const missingSenderIds = [...new Set(
      notifications
        .filter((n) => n.needsSenderHydration && n.user?.id && !hydratedSenderProfilesRef.current.has(n.user.id))
        .map((n) => n.user.id)
    )];
    if (!missingSenderIds.length) return;
    missingSenderIds.forEach((id) => hydratedSenderProfilesRef.current.add(id));
    let cancelled = false;
    let settled = false;
    socialGraphService
      .hydrateProfiles(missingSenderIds, { viewerId: user.uid })
      .then((profiles) => {
        settled = true;
        if (cancelled) {
          missingSenderIds.forEach((id) => hydratedSenderProfilesRef.current.delete(id));
          return;
        }
        if (!Array.isArray(profiles) || !profiles.length) return;
        const byId = new Map(profiles.map((p) => [p.uid || p.id, p]));
        setNotifications((prev) => prev.map((n) => {
          const senderId = n.user?.id;
          if (!senderId || !n.needsSenderHydration) return n;
          const profile = byId.get(senderId);
          if (!profile) return n;
          const name = resolveActorName([profile.displayName, profile.username], senderId);
          return {
            ...n,
            needsSenderHydration: false,
            user: {
              ...n.user,
              name,
              username: profile.username || n.user.username,
              avatar: getSafeAvatarUrl(profile.photoURL, name, senderId),
              verified: Boolean(profile.isVerified || profile.verified || n.user.verified),
            },
          };
        }));
      })
      .catch((err) => {
        settled = true;
        missingSenderIds.forEach((id) => hydratedSenderProfilesRef.current.delete(id));
        logger.warn('[Notifications] sender profile hydration skipped', { error: err?.message });
      });
    return () => {
      cancelled = true;
      if (!settled) {
        missingSenderIds.forEach((id) => hydratedSenderProfilesRef.current.delete(id));
      }
    };
  }, [user?.uid, notifications]);

  const hydratedFollowSenderIdsRef = useRef(new Set());
  useEffect(() => {
    hydratedFollowSenderIdsRef.current = new Set();
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid || !notifications.length) return;
    const missingIds = [...new Set(
      notifications
        .filter((n) => n.type === 'follow' && n.user?.id && n.user.id !== user.uid)
        .map((n) => n.user.id)
        .filter((id) => !hydratedFollowSenderIdsRef.current.has(id))
    )];
    if (!missingIds.length) return;
    missingIds.forEach((id) => hydratedFollowSenderIdsRef.current.add(id));
    let cancelled = false;
    getUserService()
      .getFollowStates(user.uid, missingIds)
      .then((states) => {
        if (cancelled || !states) return;
        const patch = {};
        if (states instanceof Map) {
          states.forEach((v, k) => { patch[k] = v; });
        } else {
          Object.assign(patch, states);
        }
        setFollowStates((prev) => ({ ...prev, ...patch }));
      })
      .catch((err) => {
        logger.warn('[Notifications] follow state hydration failed', { error: err?.message });
        missingIds.forEach((id) => hydratedFollowSenderIdsRef.current.delete(id));
      });
    return () => {
      cancelled = true;
    };
  }, [user?.uid, notifications]);

  const [authoritativeUnread, setAuthoritativeUnread] = useState(null);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  const loadOlderNotifications = useCallback(async () => {
    if (!user?.uid || !olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await notificationsService.getUserNotifications(user.uid, {
        cacheFirst: false,
        limit: 50,
        cursor: olderCursor,
      });
      const list = Array.isArray(res?.notifications) ? res.notifications : [];
      const formatted = list
        .map((item, index) => formatNotificationRef.current?.(item, index))
        .filter(Boolean);
      if (formatted.length > 0) {
        setNotifications((prev) => {
          const byId = new Map(prev.map((n) => [n.id, n]));
          for (const item of formatted) byId.set(item.id, { ...byId.get(item.id), ...item });
          return Array.from(byId.values()).sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
        });
      }
      setOlderCursor(res?.nextCursor || null);
      setHasOlder(Boolean(res?.hasMore));
    } catch (err) {
      __log.warn('[Notifications] older page failed', { error: err?.message });
      toast.error('Could not load older notifications');
    } finally {
      setLoadingOlder(false);
    }
  }, [user?.uid, olderCursor, loadingOlder]);
  const handleMarkAllRead = useCallback(async () => {
    if (markingAllRead) return;
    const previousNotifications = notifications;
    const previousUnread = authoritativeUnread;
    setMarkingAllRead(true);
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    setAuthoritativeUnread(0);
    if (user?.uid) {
      try {
        await notificationsService.markAllAsRead(user.uid);
        toast.success('All notifications marked as read');
      } catch (err) {
        __log.warn(err);
        // The server write failed, so the optimistic clear is a lie. Restore
        // the prior flags by id so notifications that arrived while the call
        // was in flight are not discarded.
        setNotifications((prev) => {
          const previousById = new Map(previousNotifications.map((n) => [n.id, n]));
          return prev.map((n) => previousById.get(n.id) || n);
        });
        setAuthoritativeUnread(previousUnread);
        toast.error('Could not sync read state');
      } finally {
        setMarkingAllRead(false);
      }
    } else {
      setNotifications(previousNotifications);
      setAuthoritativeUnread(previousUnread);
      setMarkingAllRead(false);
    }
  }, [markingAllRead, user?.uid, notifications, authoritativeUnread]);

  const handleMarkRead = async (id) => {
    if (!user?.uid) return;
    const target = notifications.find((n) => n.id === id);
    const wasUnread = Boolean(target?.unread);
    if (!wasUnread) return;
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, unread: false } : n)));
    setAuthoritativeUnread((prev) => (typeof prev === 'number' ? Math.max(0, prev - 1) : prev));
    try {
      await notificationsService.markNotificationAsRead(id, user.uid);
    } catch (err) {
      __log.warn('Notification read state could not be synced:', err);
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, unread: true } : n)));
      setAuthoritativeUnread((prev) => (typeof prev === 'number' ? prev + 1 : prev));
      toast.error('Could not mark notification as read');
    }
  };

  const handleDeleteNotification = async (e, id) => {
    e?.stopPropagation?.();
    if (!id || !user?.uid) return;
    const index = notifications.findIndex((n) => n.id === id);
    const removed = index >= 0 ? notifications[index] : null;
    const hadUnread = Boolean(removed?.unread);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    if (hadUnread) {
      setAuthoritativeUnread((prev) => (typeof prev === 'number' ? Math.max(0, prev - 1) : prev));
    }
    try {
      await notificationsService.deleteNotification(id, user.uid);
      toast.success('Notification deleted');
    } catch (err) {
      __log.warn('Notification delete failed:', err);
      if (removed) {
        setNotifications((prev) => {
          if (prev.some((n) => n.id === id)) return prev;
          const next = [...prev];
          next.splice(Math.min(index, next.length), 0, removed);
          return next;
        });
      }
      if (hadUnread) {
        setAuthoritativeUnread((prev) => (typeof prev === 'number' ? prev + 1 : prev));
      }
      toast.error(err?.message || 'Could not delete notification');
    }
  };

  const handleFriendRequest = async (notifId, action, targetUser, requestId) => {
    const fallbackSender = targetUser?.id || targetUser?.uid;
    const rid = requestId || (fallbackSender && user?.uid ? `${fallbackSender}_${user.uid}` : notifId);
    if (!user?.uid || friendActions[notifId]) return;
    setFriendActions((prev) => ({ ...prev, [notifId]: action }));
    try {
      const svc = getUserService();
      if (action === 'accepted') {
        await svc.acceptFriendRequest(rid, user.uid);
        toast.success(`You are now friends with ${targetUser?.name || 'this account'}`);
      } else {
        await svc.declineFriendRequest(rid, user.uid);
        toast.info(`Declined friend request from ${targetUser?.name || 'this account'}`);
      }
      setRequests((prev) => prev.filter((r) => (r.id || r.requestId) !== rid));
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { requestId: rid, action },
      }));
      handleMarkRead(notifId);
    } catch (err) {
      const msg = err?.message || 'Could not update the friend request.';
      if (/already processed/i.test(msg)) {
        setRequests((prev) => prev.filter((r) => (r.id || r.requestId) !== rid));
        handleMarkRead(notifId);
        toast.info('This friend request was already processed');
      } else {
        setFriendActions((prev) => {
          const next = { ...prev };
          delete next[notifId];
          return next;
        });
        toast.error(msg);
      }
    }
  };

  const handleThankCreator = (notif) => {
    const recipientId = notif?.user?.id || notif?.user?.uid;
    if (!recipientId) {
      toast.error('Could not open a message for this creator.');
      return;
    }
    handleMarkRead(notif.id);
    navigate(`/messages/new?to=${recipientId}`);
  };

  const handleNotificationClick = (notif) => {
    if (!notif) return;
    handleMarkRead(notif.id);
    if (notif.type === 'message_request') {
      navigate('/messages?tab=requests');
      return;
    }
    if (notif.type === 'follow_request') {
      // Approve/decline lives on the follow-requests sub-tab; the requester's
      // profile only offers Follow, so routing there left it unactionable.
      navigate(notif.actionUrl || '/notifications?tab=network&networkTab=follow_requests');
      return;
    }
    if (notif.type === 'friend_request') {
      // A friend request must land on the requests queue, not the sender's
      // profile (which cannot accept it).
      navigate(notif.actionUrl || '/notifications?tab=network&networkTab=requests');
      return;
    }
    if (notif.type === 'incoming_call') {
      // A ringing call must open the call screen, not the chat thread: tapping
      // the notification is the callee's answer affordance. The server stamps
      // the exact `/call/...?...callId=` URL.
      if (notif.actionUrl && String(notif.actionUrl).startsWith('/call/')) {
        navigate(notif.actionUrl);
      } else if (notif.conversationId) {
        navigate(`/call/${notif.conversationId}?incoming=1${notif.callId ? `&callId=${encodeURIComponent(notif.callId)}` : ''}`);
      } else {
        navigate('/messages');
      }
      return;
    }
    if (notif.type === 'message' || notif.type === 'group_message' || notif.type === 'story_reply' || notif.type === 'vibe_reply' || notif.type === 'voice_call' || notif.type === 'video_call' || notif.type === 'missed_call') {
      navigate(notif.conversationId ? `/messages/${notif.conversationId}` : (notif.actionUrl || '/messages'));
      return;
    }
    if (notif.type === 'tip' || notif.type === 'tip_received') {
      let tipTarget = notif.actionUrl && String(notif.actionUrl).startsWith('/') ? notif.actionUrl : null;
      if (!tipTarget && notif.videoId) tipTarget = `/sparks/${notif.videoId}`;
      if (!tipTarget && notif.postId) tipTarget = `/post/${notif.postId}`;
      navigate(tipTarget || '/wallet');
      return;
    }
    if (notif.actionUrl && (String(notif.actionUrl).startsWith('/sparks/') || String(notif.actionUrl).startsWith('/video/'))) {
      navigate(notif.actionUrl);
      return;
    }
    if (notif.videoId || notif.type?.includes('video') || notif.type?.includes('spark')) {
      // A notification id is not a video id. Falling back to it sent the tap to
      // `/sparks/<notificationId>`, a route that always 404s.
      const videoTarget = notif.postId || notif.videoId;
      navigate(videoTarget ? `/sparks/${videoTarget}` : '/sparks');
      return;
    }
    if (notif.postId) {
      navigate(`/post/${notif.postId}`);
      return;
    }
    if (notif.type?.includes('story') || notif.type?.includes('vibe_')) {
      if (notif.storyId) {
        navigate(`/stories?vibeId=${encodeURIComponent(notif.storyId)}`);
      } else {
        navigate('/stories', notif.user?.id ? { state: { vibeUserId: notif.user.id } } : undefined);
      }
      return;
    }
    if (notif.type === 'level_up' || notif.type === 'milestone_reached' || notif.type === 'daily_streak') {
      navigate(notif.actionUrl || '/progress');
      return;
    }
    if (notif.type === 'achievement_unlocked') {
      navigate(notif.actionUrl || '/achievements');
      return;
    }
    if (notif.type === 'badge_earned') {
      navigate(notif.actionUrl || '/badges');
      return;
    }
    if (notif.type === 'royal_promotion' || notif.type === 'royalty_promotion' || notif.type === 'royalty_demotion' || notif.type === 'royal_announcement' || notif.type === 'popularity_promotion') {
      navigate(notif.actionUrl || '/titles');
      return;
    }
    if (notif.type === 'verification') {
      navigate(notif.actionUrl || '/passport');
      return;
    }
    if (notif.type === 'creator_request') {
      navigate(notif.actionUrl || '/creator/onboarding');
      return;
    }
    if (notif.type === 'ad_revenue' || notif.type === 'creator_payout' || notif.type === 'post_monetized') {
      navigate(notif.actionUrl || '/creator/dashboard');
      return;
    }
    if (notif.type === 'event_invite') {
      navigate(notif.actionUrl || (notif.eventId ? `/event/${notif.eventId}` : '/event'));
      return;
    }
    if (notif.type === 'poll_ending') {
      navigate(notif.actionUrl || '/polls');
      return;
    }
    if (notif.type === 'follow' || notif.type === 'friend_accepted' || notif.type === 'follow_accepted') {
      const actorId = notif.user?.id || notif.senderId;
      if (actorId) navigate(`/profile/${actorId}`);
      return;
    }
    if (notif.communityId || notif.type?.startsWith('community_')) {
      const target = notif.actionUrl
        || (notif.communityId
          ? `/community/${notif.communityId}?tab=channels${notif.channelId ? `&channel=${notif.channelId}` : ''}`
          : null);
      if (target) navigate(target);
      return;
    }
    if (notif.type === 'coin_gift' && !(notif.actionUrl && String(notif.actionUrl).startsWith('/'))) {
      setGiftModal(notif);
      return;
    }
    if (notif.type?.includes('coin') || notif.type?.includes('gift') || notif.type?.includes('withdraw') || notif.type?.includes('payment') || notif.type?.includes('subscription')) {
      // A gift carries the surface it happened on (`/post/…`, `/messages/…`,
      // `/stories`); sending every gift tap to the wallet lost that context.
      const giftTarget = notif.actionUrl && String(notif.actionUrl).startsWith('/')
        ? notif.actionUrl
        : '/coins';
      navigate(giftTarget);
      return;
    }
    if (notif.actionUrl && String(notif.actionUrl).startsWith('/')) {
      navigate(notif.actionUrl);
      return;
    }
    // A notice with no destination is still information. Surface its text
    // instead of silently marking it read and navigating nowhere.
    const fallbackText = [notif.title, notif.message].filter(Boolean).join(' — ');
    if (fallbackText) toast.info(fallbackText);
  };

  const pendingRequestIds = useMemo(
    () => new Set((requests || []).map((r) => r.id || r.requestId).filter(Boolean)),
    [requests]
  );
  const pendingFollowRequestIds = useMemo(
    () => new Set((followRequests || []).map((r) => r.id || r.requestId).filter(Boolean)),
    [followRequests]
  );

  const filteredNotifications = useMemo(() => {
    return notifications.filter((notif) => {
      if (unreadOnly && !notif.unread) return false;
      if (activeFilter !== 'All') {
        if (
          activeFilter === 'Messages' &&
          notif.category !== 'Messages' &&
          notif.type !== 'story_reply' &&
          notif.type !== 'vibe_reply' &&
          notif.type !== 'voice_call' &&
          notif.type !== 'video_call' &&
          notif.type !== 'missed_call' &&
          notif.type !== 'incoming_call'
        ) return false;
        if (activeFilter === 'Friends' && notif.category !== 'Friends' && notif.type !== 'friend_request') return false;
        if (activeFilter === 'Mentions' && notif.category !== 'Mentions' && notif.type !== 'mention' && notif.type !== 'channel_mention') return false;
        if (activeFilter === 'Stories' && notif.category !== 'Stories' && !notif.type?.includes('story') && !notif.type?.includes('vibe_')) return false;
        if (
          activeFilter === 'Coins' &&
          notif.category !== 'Coins' &&
          !notif.type?.includes('coin') &&
          !notif.type?.includes('gift') &&
          !notif.type?.includes('tip') &&
          notif.type !== 'ad_revenue' &&
          notif.type !== 'creator_payout' &&
          notif.type !== 'payment_received' &&
          notif.type !== 'withdrawal_approved' &&
          notif.type !== 'subscription_renewal'
        ) return false;
        if (activeFilter === 'Live' && notif.category !== 'Live' && notif.type !== 'live_stream' && notif.type !== 'live_gift' && notif.type !== 'live_started') return false;
        if (activeFilter === 'System' && notif.category !== 'System' && !SYSTEM_NOTIFICATION_TYPES.has(notif.type)) return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = notif.user?.name?.toLowerCase().includes(q);
        const matchesMsg = notif.message?.toLowerCase().includes(q);
        if (!matchesName && !matchesMsg) return false;
      }
      return true;
    });
  }, [notifications, activeFilter, unreadOnly, searchQuery]);

  const groupedNotifications = useMemo(() => {
    const groups = { Now: [], Today: [], Yesterday: [], Earlier: [] };
    filteredNotifications.forEach((n) => {
      const g = groups[n.timeGroup] ? n.timeGroup : 'Earlier';
      groups[g].push(n);
    });
    return groups;
  }, [filteredNotifications]);

  // The loaded page is capped (subscribeToUserNotifications limit 50), so a
  // count derived from it under-reports ("3 unread" when 40 exist). The
  // sharded unread counter is authoritative; the window count is only the
  // fallback.
  useEffect(() => {
    if (!user?.uid) {
      setAuthoritativeUnread(null);
      return undefined;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const total = await notificationsService.getUnreadTotal(user.uid, { force: true });
        if (!cancelled && Number.isFinite(Number(total))) {
          setAuthoritativeUnread(Math.max(0, Number(total)));
        }
      } catch (error) { logIgnored('src/screens/NotificationsScreen.jsx:1476')(error);
        // Keep the page-derived fallback; the counter is an enhancement.
      }
    };
    refresh();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return () => { cancelled = true; };
    }
    window.addEventListener('arvdoul:notification-read', refresh);
    window.addEventListener('arvdoul:notification-deleted', refresh);
    window.addEventListener('arvdoul:notification-incoming', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('arvdoul:notification-read', refresh);
      window.removeEventListener('arvdoul:notification-deleted', refresh);
      window.removeEventListener('arvdoul:notification-incoming', refresh);
    };
  }, [user?.uid]);

  const windowUnreadCount = useMemo(() => {
    return notifications.filter((n) => n.unread).length;
  }, [notifications]);
  const unreadCount = authoritativeUnread ?? windowUnreadCount;

  const totalPendingNetworkCount = requests.length + followRequests.length;

  const markAllReadRef = useRef(handleMarkAllRead);
  useEffect(() => {
    markAllReadRef.current = handleMarkAllRead;
  }, [handleMarkAllRead]);

  // Coordinate live counts, filter toggles, search, and mark-all-read with TopAppBar
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('arvdoul:notifications_header_state', {
      detail: {
        unreadCount,
        pendingNetworkCount: totalPendingNetworkCount,
        unreadHydrated: authoritativeUnread !== null || notificationsResolved,
        networkHydrated: Boolean(requestsLoaded && followRequestsLoaded),
        mainTab,
        filterActive: showFilterDropdown || unreadOnly,
      },
    }));
  }, [unreadCount, totalPendingNetworkCount, authoritativeUnread, notificationsResolved, requestsLoaded, followRequestsLoaded, mainTab, showFilterDropdown, unreadOnly]);

  useEffect(() => {
    const onSearchQuery = (e) => {
      setSearchQuery(typeof e?.detail === 'string' ? e.detail : '');
    };
    const onToggleFilter = () => {
      setShowFilterDropdown((v) => !v);
    };
    const onMarkAllRead = () => {
      markAllReadRef.current?.();
    };
    window.addEventListener('arvdoul:notifications_search_query', onSearchQuery);
    window.addEventListener('arvdoul:notifications_toggle_filter', onToggleFilter);
    window.addEventListener('arvdoul:notifications_mark_all_read', onMarkAllRead);
    return () => {
      window.removeEventListener('arvdoul:notifications_search_query', onSearchQuery);
      window.removeEventListener('arvdoul:notifications_toggle_filter', onToggleFilter);
      window.removeEventListener('arvdoul:notifications_mark_all_read', onMarkAllRead);
      window.dispatchEvent(new CustomEvent('arvdoul:notifications_header_state', { detail: null }));
    };
  }, []);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredRequests = useMemo(() => {
    if (!normalizedQuery) return requests;
    return requests.filter((req) => {
      const u = req.sender || req.user || req;
      const hay = `${u.displayName || ''} ${u.username || ''} ${u.name || ''} ${u.bio || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [requests, normalizedQuery]);
  const filteredFollowRequests = useMemo(() => {
    if (!normalizedQuery) return followRequests;
    return followRequests.filter((req) => {
      const u = req.peerProfile || req.fromUser || req.sender || {
        displayName: req.fromUserDisplayName,
        username: req.fromUserUsername,
      };
      const hay = `${u.displayName || ''} ${u.username || ''} ${u.name || ''} ${u.bio || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [followRequests, normalizedQuery]);
  const filteredFollowers = useMemo(() => {
    if (!normalizedQuery) return followers;
    return followers.filter((u) => {
      const hay = `${u.displayName || ''} ${u.username || ''} ${u.bio || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [followers, normalizedQuery]);
  const filteredFollowing = useMemo(() => {
    if (!normalizedQuery) return following;
    return following.filter((u) => {
      const hay = `${u.displayName || ''} ${u.username || ''} ${u.bio || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [following, normalizedQuery]);
  const filteredRecommended = useMemo(() => {
    if (!normalizedQuery) return recommended;
    return recommended.filter((u) => {
      const hay = `${u.displayName || ''} ${u.username || ''} ${u.bio || ''}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
  }, [recommended, normalizedQuery]);

  useEffect(() => {
    vibeRingCheckedRef.current = new Set();
    setVibeRingMap(new Map());
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    const candidateIds = new Set();
    if (mainTab === 'alerts') {
      notifications.slice(0, 45).forEach((n) => {
        if (n?.user?.id && n.user.id !== user.uid) candidateIds.add(n.user.id);
      });
    } else {
      const list = networkTab === 'requests'
        ? requests
        : networkTab === 'followRequests'
          ? followRequests
          : networkTab === 'followers'
            ? followers
            : networkTab === 'following'
              ? following
              : recommended;
      list.slice(0, 45).forEach((row) => {
        const id = row?.fromUserId || row?.id || row?.uid;
        if (id && id !== user.uid) candidateIds.add(id);
      });
    }
    const pendingIds = Array.from(candidateIds).filter((id) => !vibeRingCheckedRef.current.has(id));
    if (pendingIds.length === 0) return;

    let cancelled = false;
    pendingIds.forEach((id) => vibeRingCheckedRef.current.add(id));
    getStoryService()
      .getUserVibeRingStates(pendingIds, user.uid)
      .then((resMap) => {
        if (cancelled || !(resMap instanceof Map) || resMap.size === 0) return;
        setVibeRingMap((prev) => {
          const next = new Map(prev);
          resMap.forEach((val, k) => next.set(k, val));
          return next;
        });
      })
      .catch(() => {
        pendingIds.forEach((id) => vibeRingCheckedRef.current.delete(id));
      });
    return () => {
      cancelled = true;
    };
  }, [
    user?.uid,
    mainTab,
    networkTab,
    notifications,
    requests,
    followRequests,
    followers,
    following,
    recommended,
  ]);

  return (
    <div className={cn(
      "min-h-screen pb-24 transition-colors duration-200",
      isDark ? "bg-[#03071B] text-white" : "bg-[#F6F8FC] text-slate-900"
    )}>
      {/* Navigation & Filter Bar (standalone header omitted when TopAppBar is active) */}
      <div className={cn(
        "border-b transition-colors",
        !hasTopAppBar && cn("sticky top-0 z-30 px-4 pt-3", blurEnabled && "backdrop-blur-xl"),
        hasTopAppBar && "px-3 sm:px-4 pt-2",
        isDark
          ? hasTopAppBar
            ? "bg-transparent border-white/[0.08]"
            : blurEnabled
              ? "bg-[#03071B]/90 border-white/[0.08]"
              : "bg-[#03071B] border-white/[0.08]"
          : hasTopAppBar
            ? "bg-transparent border-slate-200/80"
            : blurEnabled
              ? "bg-[#F6F8FC]/90 border-slate-200"
              : "bg-[#F6F8FC] border-slate-200"
      )}>
        <div className="max-w-3xl mx-auto">
          {!hasTopAppBar && (
            <div className="flex items-center justify-between gap-3 mb-2">
              <div className="flex items-center gap-2 text-xs">
                <span className={cn("font-semibold", isDark ? "text-slate-300" : "text-slate-700")}>
                  Activity &amp; Updates
                </span>
                {unreadCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className={cn("font-semibold tabular-nums", isDark ? "text-purple-400" : "text-purple-700")}>
                      {unreadCount} unread
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowSearch((v) => !v)}
                  aria-label="Search notifications"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer",
                    showSearch
                      ? isDark ? "bg-purple-500/20 text-purple-300" : "bg-purple-50 text-purple-700"
                      : isDark ? "bg-white/[0.05] hover:bg-white/10 text-slate-300" : "bg-white border border-slate-200 hover:bg-slate-100 text-slate-700"
                  )}
                >
                  <Search className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setShowFilterDropdown((v) => !v)}
                  aria-label="Filter notifications"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer",
                    showFilterDropdown || unreadOnly
                      ? isDark ? "bg-purple-500/20 text-purple-300" : "bg-purple-50 text-purple-700"
                      : isDark ? "bg-white/[0.05] hover:bg-white/10 text-slate-300" : "bg-white border border-slate-200 hover:bg-slate-100 text-slate-700"
                  )}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  disabled={markingAllRead}
                  title="Mark all as read"
                  aria-label="Mark all as read"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer",
                    isDark ? "bg-white/[0.05] hover:bg-white/10 text-slate-300" : "bg-white border border-slate-200 hover:bg-slate-100 text-slate-700"
                  )}
                >
                  <CheckCircle2 className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => navigate('/settings')}
                  aria-label="Notification settings"
                  className={cn(
                    "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer",
                    isDark ? "bg-white/[0.05] hover:bg-white/10 text-slate-300" : "bg-white border border-slate-200 hover:bg-slate-100 text-slate-700"
                  )}
                >
                  <Settings className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Filter Dropdown Bar (Unread toggle + Quick reset) */}
          <AnimatePresence>
            {showFilterDropdown && (
              <motion.div
                initial={motionEnabled ? { height: 0, opacity: 0 } : false}
                animate={{ height: 'auto', opacity: 1 }}
                exit={motionEnabled ? { height: 0, opacity: 0 } : undefined}
                transition={motionEnabled ? undefined : { duration: 0 }}
                className="overflow-hidden pb-2.5"
              >
                <div className={cn(
                  "p-2 rounded-2xl border flex items-center justify-between gap-2 text-xs",
                  isDark ? cn("bg-[#03071B]/95 border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]", blurEnabled && "backdrop-blur-md") : "bg-white border-slate-200 shadow-sm"
                )}>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setUnreadOnly(false)}
                      className={cn(
                        "min-h-[44px] px-3.5 rounded-xl font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                        !unreadOnly
                          ? isDark ? "bg-purple-500/20 text-purple-200" : "bg-purple-50 text-purple-700"
                          : isDark ? "text-slate-400 hover:text-white" : "text-slate-600 hover:text-slate-900"
                      )}
                    >
                      All alerts
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnreadOnly(true)}
                      className={cn(
                        "min-h-[44px] px-3.5 rounded-xl font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer",
                        unreadOnly
                          ? isDark ? "bg-purple-500/20 text-purple-200" : "bg-purple-50 text-purple-700"
                          : isDark ? "text-slate-400 hover:text-white" : "text-slate-600 hover:text-slate-900"
                      )}
                    >
                      Unread only
                    </button>
                  </div>
                  {(unreadOnly || activeFilter !== 'All' || searchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setUnreadOnly(false);
                        setActiveFilter('All');
                        setSearchQuery('');
                      }}
                      className={cn(
                        "min-h-[44px] px-3 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer hover:underline",
                        isDark ? "text-slate-300" : "text-slate-700"
                      )}
                    >
                      Reset
                    </button>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Segmented iOS Main Tab Switcher: Alerts vs Network */}
          <div
            role="tablist"
            aria-label="Notification sections"
            className={cn(
              "p-1 rounded-2xl border flex items-center gap-1",
              isDark
                ? blurEnabled
                  ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                  : "bg-[#0B1435] border-white/[0.08]"
                : "bg-slate-200/60 border-slate-200/80"
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={mainTab === 'alerts'}
              onClick={() => setMainTab('alerts')}
              className={cn(
                "relative flex-1 min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-all cursor-pointer",
                mainTab === 'alerts'
                  ? isDark
                    ? "bg-white/[0.08] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] border border-white/[0.12]"
                    : "bg-white text-slate-950 shadow-sm border border-slate-200/60"
                  : isDark
                    ? "text-slate-400 hover:text-slate-200"
                    : "text-slate-600 hover:text-slate-900"
              )}
            >
              <Bell className={cn("w-4 h-4 shrink-0", mainTab === 'alerts' && "text-arvdoul-purple")} />
              <span>Alerts</span>
              {unreadCount > 0 && (
                <span className={cn(
                  "px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums",
                  mainTab === 'alerts'
                    ? isDark ? "bg-purple-500/20 text-purple-200" : "bg-purple-50 text-purple-700"
                    : isDark ? "text-slate-500" : "text-slate-500"
                )}>
                  {unreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={mainTab === 'network'}
              onClick={() => setMainTab('network')}
              className={cn(
                "relative flex-1 min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-all cursor-pointer",
                mainTab === 'network'
                  ? isDark
                    ? "bg-white/[0.08] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] border border-white/[0.12]"
                    : "bg-white text-slate-950 shadow-sm border border-slate-200/60"
                  : isDark
                    ? "text-slate-400 hover:text-slate-200"
                    : "text-slate-600 hover:text-slate-900"
              )}
            >
              <Users className={cn("w-4 h-4 shrink-0", mainTab === 'network' && "text-arvdoul-purple")} />
              <span>Network &amp; Friends</span>
              {totalPendingNetworkCount > 0 && (
                <span className={cn(
                  "px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums",
                  isDark ? "bg-purple-500/25 text-purple-200" : "bg-purple-100 text-purple-700"
                )}>
                  {totalPendingNetworkCount}
                </span>
              )}
            </button>
          </div>

          {/* Standalone Collapsible Search Input (only when TopAppBar is absent) */}
          {!hasTopAppBar && (
            <AnimatePresence>
              {showSearch && (
                <motion.div
                  initial={motionEnabled ? { height: 0, opacity: 0 } : false}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={motionEnabled ? { height: 0, opacity: 0 } : undefined}
                  transition={motionEnabled ? undefined : { duration: 0 }}
                  className="pt-3 overflow-hidden"
                >
                  <div className={cn(
                    "flex items-center gap-2 px-3.5 min-h-[44px] rounded-xl border",
                    isDark
                      ? blurEnabled
                        ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08]"
                        : "bg-[#0B1435] border-white/[0.08]"
                      : "bg-white border-slate-200"
                  )}>
                    <Search className="w-4 h-4 text-slate-400 shrink-0" />
                    <input
                      aria-label="Search in notifications..."
                      type="text"
                      placeholder="Search in notifications..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="bg-transparent text-xs sm:text-sm w-full outline-none py-2"
                      autoFocus
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="min-w-[40px] min-h-[40px] rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          )}

          {/* Active TopAppBar search indicator */}
          {hasTopAppBar && searchQuery.trim() && (
            <div className="pt-2.5 flex items-center justify-between text-xs">
              <span className={cn("truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                Filtering by <span className={cn("font-semibold", isDark ? "text-white" : "text-slate-900")}>&ldquo;{searchQuery.trim()}&rdquo;</span>
              </span>
            </div>
          )}

          {/* Sub-Filters / Sub-Tabs */}
          {mainTab === 'alerts' ? (
            <div className="py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {FILTERS.map((f) => {
                const isActive = activeFilter === f.id;
                return (
                  <button
                    type="button"
                    key={f.id}
                    onClick={() => {
                      if (f.id === 'Friends') {
                        setMainTab('network');
                        setNetworkTab('requests');
                      } else {
                        setActiveFilter(f.id);
                      }
                    }}
                    className={cn(
                      "min-h-[44px] px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors flex items-center gap-1.5 cursor-pointer border",
                      isActive
                        ? isDark
                          ? "bg-purple-500/15 text-purple-200 border-purple-400/30"
                          : "bg-purple-50 text-purple-700 border-purple-200"
                        : isDark
                          ? "bg-transparent text-slate-400 border-transparent hover:bg-white/[0.05] hover:text-white"
                          : "bg-transparent text-slate-600 border-transparent hover:bg-slate-200/60 hover:text-slate-900"
                    )}
                  >
                    {f.icon && <f.icon className="w-3.5 h-3.5 shrink-0" />}
                    <span>{f.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="py-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {[
                { id: 'requests', label: 'Requests', count: filteredRequests.length },
                ...(filteredFollowRequests.length > 0
                  ? [{ id: 'followRequests', label: 'Follow Requests', count: filteredFollowRequests.length }]
                  : []),
                { id: 'followers', label: 'Followers', count: filteredFollowers.length },
                { id: 'following', label: 'Following', count: filteredFollowing.length },
                { id: 'recommended', label: 'Suggested', count: filteredRecommended.length },
              ].map((nt) => {
                const isActive = networkTab === nt.id;
                return (
                  <button
                    type="button"
                    key={nt.id}
                    onClick={() => setNetworkTab(nt.id)}
                    className={cn(
                      "min-h-[44px] px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors flex items-center gap-1.5 cursor-pointer border",
                      isActive
                        ? isDark
                          ? "bg-purple-500/15 text-purple-200 border-purple-400/30"
                          : "bg-purple-50 text-purple-700 border-purple-200"
                        : isDark
                          ? "bg-transparent text-slate-400 border-transparent hover:bg-white/[0.05] hover:text-white"
                          : "bg-transparent text-slate-600 border-transparent hover:bg-slate-200/60 hover:text-slate-900"
                    )}
                  >
                    <span>{nt.label}</span>
                    {nt.count > 0 && (
                      <span className={cn(
                        "text-[11px] font-bold tabular-nums",
                        isActive
                          ? isDark ? "text-purple-200" : "text-purple-700"
                          : isDark ? "text-slate-500" : "text-slate-400"
                      )}>
                        {nt.count}
                      </span>
                    )}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => loadNetwork(true)}
                disabled={networkLoading}
                title="Refresh network"
                aria-label="Refresh network"
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors ml-auto shrink-0 cursor-pointer",
                  isDark ? "text-slate-400 hover:text-white bg-white/[0.04]" : "text-slate-600 hover:text-slate-900 bg-white border border-slate-200"
                )}
              >
                <RefreshCw className={cn("w-3.5 h-3.5", networkLoading && "animate-spin")} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <main className="max-w-3xl mx-auto px-4 pt-4 space-y-6">
        {mainTab === 'network' ? (
          <div className="space-y-4">
            {networkLoading && (
              (networkTab === 'requests' && requests.length === 0) ||
              (networkTab === 'followRequests' && followRequests.length === 0) ||
              (networkTab === 'followers' && followers.length === 0) ||
              (networkTab === 'following' && following.length === 0) ||
              (networkTab === 'recommended' && recommended.length === 0)
            ) ? (
              <ConnectionsSkeleton isDark={isDark} count={5} />
            ) : networkError ? (
              <ErrorState
                title="Could not load your network"
                message={networkError}
                onRetry={() => loadNetwork(true)}
              />
            ) : networkTab === 'requests' ? (
              filteredRequests.length === 0 ? (
                <EmptyState
                  title={normalizedQuery ? 'No Matching Requests' : 'No Pending Friend Requests'}
                  description={normalizedQuery ? `No friend request matched "${searchQuery}".` : "When someone sends you a friend request, you'll see them here."}
                  icon={<Users className="w-8 h-8" />}
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredRequests.map((req) => {
                    const rawReqUser = req.peerProfile || req.sender || req.user || req;
                    const reqId = req.id || req.requestId;
                    const peerUid = req.fromUserId || rawReqUser.id || rawReqUser.uid;
                    const reqUser = {
                      ...rawReqUser,
                      id: rawReqUser.id || rawReqUser.uid || req.fromUserId,
                      displayName: rawReqUser.displayName || req.fromUserDisplayName,
                      username: rawReqUser.username || req.fromUserUsername,
                      name: rawReqUser.name || req.senderName,
                    };
                    const reqName = resolveActorName([reqUser.displayName, reqUser.username, reqUser.name], reqUser.id || reqUser.uid || reqId);
                    const reqAvatar = reqUser.photoURL || reqUser.avatar || req.fromUserPhotoURL || req.senderAvatar || null;
                    const reqHandle = reqUser.username || req.fromUserUsername || null;
                    return (
                      <div
                        key={reqId}
                        className={cn(
                          "p-3.5 rounded-2xl border flex items-center justify-between gap-3 transition-colors",
                          isDark
                            ? blurEnabled
                              ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                              : "bg-[#0B1435] border-white/[0.08]"
                            : "bg-white border-slate-200/80"
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ProfileAvatar
                            src={reqAvatar}
                            name={reqName}
                            userId={peerUid || reqId}
                            size={44}
                            shape="rounded"
                            hasStory={Boolean(vibeRingMap.get(peerUid)?.hasStory)}
                            hasUnseen={Boolean(vibeRingMap.get(peerUid)?.hasUnseen)}
                            onStoryPress={vibeRingMap.get(peerUid)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: peerUid } }) : undefined}
                            onPress={() => peerUid && navigate(`/profile/${peerUid}`)}
                          />
                          <button
                            type="button"
                            onClick={() => peerUid && navigate(`/profile/${peerUid}`)}
                            className="min-w-0 flex-1 min-h-[44px] text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <p className="font-semibold text-sm truncate">{reqName}</p>
                            <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                              {reqHandle ? `@${reqHandle}` : (reqUser.bio || 'Wants to connect with you')}
                            </p>
                          </button>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleNetworkRequest(reqId, true)}
                            disabled={pendingNetworkAction === reqId}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => handleNetworkRequest(reqId, false)}
                            disabled={pendingNetworkAction === reqId}
                            className={cn(
                              "min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                              isDark ? "border-white/15 hover:bg-white/5 text-slate-300" : "border-slate-300 hover:bg-slate-100 text-slate-700"
                            )}
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : networkTab === 'followRequests' ? (
              filteredFollowRequests.length === 0 ? (
                <EmptyState
                  title={normalizedQuery ? 'No Matching Follow Requests' : 'No Follow Requests'}
                  description={normalizedQuery ? `No follow request matched "${searchQuery}".` : 'Private-account follow requests will appear here for you to approve.'}
                  icon={<UserCheck className="w-8 h-8" />}
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredFollowRequests.map((req) => {
                    const reqUser = req.peerProfile || req.fromUser || req.sender || {
                      id: req.fromUserId,
                      displayName: req.fromUserDisplayName,
                      username: req.fromUserUsername,
                      photoURL: req.fromUserPhotoURL,
                    };
                    const reqName = resolveActorName([reqUser.displayName, reqUser.username, reqUser.name, req.fromUserDisplayName, req.fromUserUsername], req.fromUserId || reqUser.id || reqUser.uid || req.id);
                    const reqAvatar = reqUser.photoURL || reqUser.avatar || req.fromUserPhotoURL || null;
                    const busy = pendingFollowRequestAction === req.id;
                    return (
                      <div
                        key={req.id}
                        className={cn(
                          "p-3.5 rounded-2xl border flex items-center justify-between gap-3 transition-colors",
                          isDark
                            ? blurEnabled
                              ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                              : "bg-[#0B1435] border-white/[0.08]"
                            : "bg-white border-slate-200/80"
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ProfileAvatar
                            src={reqAvatar}
                            name={reqName}
                            userId={req.fromUserId || reqUser.id || reqUser.uid}
                            size={44}
                            shape="rounded"
                            hasStory={Boolean(vibeRingMap.get(req.fromUserId || reqUser.id || reqUser.uid)?.hasStory)}
                            hasUnseen={Boolean(vibeRingMap.get(req.fromUserId || reqUser.id || reqUser.uid)?.hasUnseen)}
                            onStoryPress={vibeRingMap.get(req.fromUserId || reqUser.id || reqUser.uid)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: req.fromUserId || reqUser.id || reqUser.uid } }) : undefined}
                            onPress={() => navigate(`/profile/${req.fromUserId || reqUser.id || reqUser.uid}`)}
                          />
                          <button
                            type="button"
                            onClick={() => navigate(`/profile/${req.fromUserId || reqUser.id || reqUser.uid}`)}
                            className="min-w-0 flex-1 min-h-[44px] text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <p className="font-semibold text-sm truncate">{reqName}</p>
                            <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                              {reqUser.username ? `@${reqUser.username} · ` : ''}
                              {reqUser.bio || 'Requested to follow you'}
                            </p>
                          </button>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleFollowRequestAction(req, true)}
                            disabled={busy}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFollowRequestAction(req, false)}
                            disabled={busy}
                            className={cn(
                              "min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                              isDark ? "border-white/15 hover:bg-white/5 text-slate-300" : "border-slate-300 hover:bg-slate-100 text-slate-700"
                            )}
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : networkTab === 'followers' ? (
              filteredFollowers.length === 0 ? (
                <EmptyState
                  title={normalizedQuery ? 'No Matching Followers' : 'No Followers Yet'}
                  description={normalizedQuery ? `No follower matched "${searchQuery}".` : 'Share great stories and posts to grow your audience on Arvdoul.'}
                  icon={<Users className="w-8 h-8" />}
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredFollowers.map((fUser) => {
                    const fName = resolveActorName([fUser.displayName, fUser.username], fUser.id || fUser.uid);
                    const fId = fUser.id || fUser.uid;
                    const state = followStates[fId] || { isFollowing: false, requestStatus: null };
                    const rowStatus = networkActionState[fId];
                    const isRequested = state.requestStatus === 'pending';
                    return (
                      <div
                        key={fId}
                        className={cn(
                          "p-3.5 rounded-2xl border flex items-center justify-between gap-3",
                          isDark
                            ? blurEnabled
                              ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                              : "bg-[#0B1435] border-white/[0.08]"
                            : "bg-white border-slate-200/80"
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ProfileAvatar
                            src={fUser.photoURL}
                            name={fName}
                            userId={fId}
                            size={44}
                            shape="rounded"
                            hasStory={Boolean(vibeRingMap.get(fId)?.hasStory)}
                            hasUnseen={Boolean(vibeRingMap.get(fId)?.hasUnseen)}
                            onStoryPress={vibeRingMap.get(fId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: fId } }) : undefined}
                            onPress={() => navigate(`/profile/${fId}`)}
                          />
                          <button
                            type="button"
                            onClick={() => navigate(`/profile/${fId}`)}
                            className="min-w-0 flex-1 min-h-[44px] text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <p className="font-semibold text-sm truncate">{fName}</p>
                            {(fUser.username || fUser.bio) && (
                              <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                                {fUser.username ? `@${fUser.username}` : ''}
                                {fUser.username && fUser.bio ? ' · ' : ''}
                                {fUser.bio || ''}
                              </p>
                            )}
                          </button>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isRequested) {
                                handleCancelFollowRequest(fId);
                              } else {
                                handleToggleFollow(fUser, state.isFollowing);
                              }
                            }}
                            disabled={rowStatus === 'loading'}
                            className={cn(
                              "min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer",
                              state.isFollowing
                                ? isDark
                                  ? "bg-white/10 text-slate-200 hover:bg-white/15"
                                  : "bg-slate-200 text-slate-800 hover:bg-slate-300"
                                : isRequested
                                  ? isDark
                                    ? "bg-white/10 text-slate-300 border border-white/15"
                                    : "bg-slate-100 text-slate-700 border border-slate-300"
                                  : "text-white"
                            )}
                            style={!state.isFollowing && !isRequested ? { background: BRAND_GRADIENT } : undefined}
                          >
                            {rowStatus === 'loading' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isRequested ? (
                              'Requested'
                            ) : state.isFollowing ? (
                              'Following'
                            ) : (
                              'Follow Back'
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : networkTab === 'following' ? (
              filteredFollowing.length === 0 ? (
                <EmptyState
                  title={normalizedQuery ? 'No Matching Accounts' : 'Not Following Anyone Yet'}
                  description={normalizedQuery ? `No followed account matched "${searchQuery}".` : 'Follow creators and friends to see their latest sparks and posts.'}
                  icon={<Users className="w-8 h-8" />}
                />
              ) : (
                <div className="space-y-2.5">
                  {filteredFollowing.map((gUser) => {
                    const gId = gUser.id || gUser.uid;
                    const gName = resolveActorName([gUser.displayName, gUser.username], gId);
                    return (
                      <div
                        key={gId}
                        className={cn(
                          "p-3.5 rounded-2xl border flex items-center justify-between gap-3",
                          isDark
                            ? blurEnabled
                              ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                              : "bg-[#0B1435] border-white/[0.08]"
                            : "bg-white border-slate-200/80"
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <ProfileAvatar
                            src={gUser.photoURL}
                            name={gName}
                            userId={gId}
                            size={44}
                            shape="rounded"
                            hasStory={Boolean(vibeRingMap.get(gId)?.hasStory)}
                            hasUnseen={Boolean(vibeRingMap.get(gId)?.hasUnseen)}
                            onStoryPress={vibeRingMap.get(gId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: gId } }) : undefined}
                            onPress={() => navigate(`/profile/${gId}`)}
                          />
                          <button
                            type="button"
                            onClick={() => navigate(`/profile/${gId}`)}
                            className="min-w-0 flex-1 min-h-[44px] text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <p className="font-semibold text-sm truncate">{gName}</p>
                            {(gUser.username || gUser.bio) && (
                              <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                                {gUser.username ? `@${gUser.username}` : ''}
                                {gUser.username && gUser.bio ? ' · ' : ''}
                                {gUser.bio || ''}
                              </p>
                            )}
                          </button>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleFollow(gUser, true);
                            }}
                            disabled={networkActionState[gId] === 'loading'}
                            className={cn(
                              "min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer border",
                              isDark
                                ? "bg-white/[0.06] border-white/10 hover:bg-red-500/15 hover:text-red-300 hover:border-red-500/30 text-slate-200"
                                : "bg-slate-100 border-slate-200 hover:bg-red-50 hover:text-red-600 hover:border-red-200 text-slate-700"
                            )}
                          >
                            {networkActionState[gId] === 'loading' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              'Following'
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : filteredRecommended.length === 0 ? (
              <EmptyState
                title={normalizedQuery ? 'No Matching Suggestions' : 'No Recommendations Available'}
                description={normalizedQuery ? `No suggested person matched "${searchQuery}".` : 'Check back later for suggested creators and friends.'}
                icon={<Sparkles className="w-8 h-8" />}
              />
            ) : (
              <div className="space-y-2.5">
                {filteredRecommended.map((rUser) => {
                  const rId = rUser.id || rUser.uid;
                  const rName = resolveActorName([rUser.displayName, rUser.username], rId);
                  const actionStatus = networkActionState[rId];
                  return (
                    <div
                      key={rId}
                      className={cn(
                        "p-3.5 rounded-2xl border flex items-center justify-between gap-3",
                        isDark
                          ? blurEnabled
                            ? "bg-white/[0.025] backdrop-blur-2xl border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                            : "bg-[#0B1435] border-white/[0.08]"
                          : "bg-white border-slate-200/80"
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <ProfileAvatar
                          src={rUser.photoURL}
                          name={rName}
                          userId={rId}
                          size={44}
                          shape="rounded"
                          hasStory={Boolean(vibeRingMap.get(rId)?.hasStory)}
                          hasUnseen={Boolean(vibeRingMap.get(rId)?.hasUnseen)}
                          onStoryPress={vibeRingMap.get(rId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: rId } }) : undefined}
                          onPress={() => navigate(`/profile/${rId}`)}
                        />
                        <button
                          type="button"
                          onClick={() => navigate(`/profile/${rId}`)}
                          className="min-w-0 flex-1 min-h-[44px] text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <p className="font-semibold text-sm truncate">{rName}</p>
                          <p className={cn("text-xs truncate", isDark ? "text-slate-400" : "text-slate-500")}>
                            {rUser.username ? `@${rUser.username} · ` : ''}
                            {rUser.bio || 'Suggested creator'}
                          </p>
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (actionStatus === 'requested' || actionStatus === 'connected' || actionStatus === 'following') {
                            navigate(`/profile/${rId}`);
                          } else {
                            handleConnectUser(rUser);
                          }
                        }}
                        disabled={actionStatus === 'loading'}
                        className={cn(
                          "min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer",
                          actionStatus === 'requested' || actionStatus === 'connected' || actionStatus === 'following'
                            ? isDark
                              ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "text-white"
                        )}
                        style={
                          actionStatus === 'requested' || actionStatus === 'connected' || actionStatus === 'following'
                            ? undefined
                            : { background: BRAND_GRADIENT }
                        }
                      >
                        {actionStatus === 'loading' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : actionStatus === 'requested' ? (
                          'Requested'
                        ) : actionStatus === 'following' ? (
                          'Following'
                        ) : actionStatus === 'connected' ? (
                          'Connected'
                        ) : (
                          'Connect'
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Push Notification Opt-In / Blocked Helper Banner */}
            {(pushStatus === 'default' || pushStatus === 'denied') && !dismissPushBanner && (
              <div className={cn(
                "p-4 rounded-2xl border flex items-center justify-between gap-3",
                isDark
                  ? (blurEnabled
                      ? "bg-white/[0.03] backdrop-blur-2xl border-purple-500/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                      : "bg-[#0B1435] border-purple-500/35")
                  : "bg-white border-purple-200"
              )}>
                <div className="flex items-center gap-3 min-w-0">
                  <div className={cn(
                    "w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
                    pushStatus === 'denied'
                      ? (isDark ? "bg-amber-500/15 text-amber-300" : "bg-amber-50 text-amber-700")
                      : (isDark ? "bg-purple-500/15 text-purple-400" : "bg-purple-50 text-purple-700")
                  )}>
                    <Bell className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className={cn("text-xs sm:text-sm font-bold", isDark ? "text-white" : "text-slate-900")}>
                      {pushStatus === 'denied' ? 'Push Alerts Blocked in Browser' : 'Enable Push Alerts'}
                    </h3>
                    <p className={cn("text-xs line-clamp-2", isDark ? "text-slate-400" : "text-slate-600")}>
                      {pushStatus === 'denied'
                        ? 'Allow Notifications for Arvdoul in your browser site settings to receive instant push alerts.'
                        : 'Get instant alerts for messages, coin gifts, and live broadcasts.'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {pushStatus === 'default' && (
                    <button
                      type="button"
                      onClick={handleEnablePush}
                      disabled={requestingPush}
                      className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      {requestingPush ? 'Enabling…' : 'Enable'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDismissPushBanner(true)}
                    className={cn(
                      "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center cursor-pointer",
                      isDark ? "text-slate-400 hover:text-white" : "text-slate-500 hover:text-slate-900"
                    )}
                    title="Dismiss"
                    aria-label="Dismiss push notification banner"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Timeline Groupings: Now, Today, Yesterday, Earlier */}
            {['Now', 'Today', 'Yesterday', 'Earlier'].map((groupKey) => {
              const items = groupedNotifications[groupKey] || [];
              if (items.length === 0) return null;
              const hasNewerGroups =
                (groupedNotifications.Now?.length || 0) > 0 ||
                (groupedNotifications.Today?.length || 0) > 0 ||
                (groupedNotifications.Yesterday?.length || 0) > 0;
              const isExpanded =
                groupKey === 'Earlier' &&
                !earlierManuallyToggled &&
                (!hasNewerGroups || activeFilter !== 'All' || unreadOnly || Boolean(searchQuery.trim()))
                  ? true
                  : expandedSections[groupKey];

              return (
                <section key={groupKey} className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (groupKey === 'Earlier') {
                        setEarlierManuallyToggled(true);
                        setExpandedSections((prev) => ({ ...prev, Earlier: !isExpanded }));
                        return;
                      }
                      setExpandedSections((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
                    }}
                    className={cn(
                      "w-full min-h-[44px] flex items-center justify-between px-1 py-1 text-xs font-semibold uppercase tracking-wider cursor-pointer",
                      isDark ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-800"
                    )}
                  >
                    <span>{groupKey}</span>
                    <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", isExpanded ? "rotate-0" : "-rotate-90")} />
                  </button>

                  <AnimatePresence>
                    {isExpanded && (
                      <motion.div
                        initial={motionEnabled ? { height: 0, opacity: 0 } : false}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={motionEnabled ? { height: 0, opacity: 0 } : undefined}
                        transition={motionEnabled ? undefined : { duration: 0 }}
                        className="space-y-2"
                      >
                        {items.map((item) => (
                          <div
                            key={item.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => handleNotificationClick(item)}
                            onKeyDown={(e) => {
                              if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                                e.preventDefault();
                                handleNotificationClick(item);
                              }
                            }}
                            className={cn(
                              "relative group rounded-2xl p-3.5 transition-colors border flex items-center justify-between gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                              item.unread
                                ? isDark
                                  ? "bg-[#0E1844]/90 border-purple-500/30 hover:border-purple-400/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                                  : "bg-white border-purple-200"
                                : isDark
                                  ? "bg-[#0B1435]/85 border-white/[0.08] hover:border-white/15"
                                  : "bg-white/80 border-slate-200/80 hover:border-slate-300"
                            )}
                          >
                            {/* Avatar with type emblem and Stories Ring */}
                            <div className="relative shrink-0">
                              <ProfileAvatar
                                src={item.user.avatar}
                                name={item.user.name}
                                userId={item.user.id}
                                size={44}
                                shape="rounded"
                                hasStory={Boolean(item.user?.id && vibeRingMap.get(item.user.id)?.hasStory)}
                                hasUnseen={Boolean(item.user?.id && vibeRingMap.get(item.user.id)?.hasUnseen)}
                                onStoryPress={
                                  item.user?.id && vibeRingMap.get(item.user.id)?.hasStory
                                    ? () => {
                                        handleMarkRead(item.id);
                                        navigate('/stories', { state: { vibeUserId: item.user.id } });
                                      }
                                    : undefined
                                }
                                onPress={() => handleNotificationClick(item)}
                              />
                              {item.type === 'friend_request' && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-emerald-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <Users className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {(item.type === 'follow' || item.type === 'follow_request') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-purple-600 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <UserPlus className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {(item.type === 'coin_gift' || item.type === 'tip' || item.type === 'tip_received' || item.type === 'ad_revenue' || item.type === 'creator_payout') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <DollarSign className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {item.type === 'missed_call' && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-rose-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <PhoneMissed className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {(item.type === 'story_reply' || item.type === 'vibe_reply' || item.type === 'comment' || item.type === 'reply') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-pink-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <MessageCircle className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {item.type === 'post_like' && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-rose-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <Heart className="w-2.5 h-2.5 fill-current" />
                                </div>
                              )}
                              {(item.type === 'mention' || item.type === 'channel_mention') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-indigo-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <AtSign className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {item.type === 'story_view' && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-cyan-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <Eye className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {(item.type === 'royal_promotion' || item.type === 'royalty_promotion' || item.type === 'royal_announcement') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <Crown className="w-2.5 h-2.5" />
                                </div>
                              )}
                              {(item.type === 'level_up' || item.type === 'achievement_unlocked' || item.type === 'badge_earned' || item.type === 'daily_streak') && (
                                <div className={cn("absolute -bottom-1 -right-1 z-30 pointer-events-none w-5 h-5 rounded-full bg-arvdoul-gradient text-white flex items-center justify-center ring-2", isDark ? "ring-[#03071B]" : "ring-white")}>
                                  <Sparkles className="w-2.5 h-2.5" />
                                </div>
                              )}
                            </div>

                            {/* Center Details */}
                            <div className="flex-1 min-w-0 pr-2">
                              <div className="flex items-center gap-1.5">
                                <span className={cn("font-semibold text-xs sm:text-sm truncate", isDark ? "text-white" : "text-slate-900")}>
                                  {item.user.name}
                                </span>
                                {item.user.verified && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                )}
                              </div>

                              <p className={cn("text-xs mt-0.5", isDark ? "text-slate-300" : "text-slate-600")}>
                                {item.message}
                              </p>

                              <span className={cn("text-[11px] mt-1 block", isDark ? "text-slate-500" : "text-slate-400")}>
                                {item.timestamp}
                              </span>
                            </div>

                            {/* Right Actions */}
                            <div className="flex items-center gap-2 shrink-0">
                              {item.type === 'friend_request' && (
                                <div className="flex items-center gap-1.5">
                                  {friendActions[item.id] === 'accepted' ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-emerald-400 bg-emerald-500/15" : "text-emerald-700 bg-emerald-50")}>
                                      Friends
                                    </span>
                                  ) : friendActions[item.id] === 'declined' ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-slate-400 bg-white/5" : "text-slate-600 bg-slate-100")}>
                                      Declined
                                    </span>
                                  ) : (requestsLoaded && item.requestId && !pendingRequestIds.has(item.requestId)) ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-slate-400 bg-white/5" : "text-slate-600 bg-slate-100")}>
                                      Processed
                                    </span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        disabled={Boolean(pendingNetworkAction)}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleFriendRequest(item.id, 'accepted', item.user, item.requestId);
                                        }}
                                        className="min-h-[44px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                                        style={{ background: BRAND_GRADIENT }}
                                      >
                                        Accept
                                      </button>
                                      <button
                                        type="button"
                                        disabled={Boolean(pendingNetworkAction)}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleFriendRequest(item.id, 'declined', item.user, item.requestId);
                                        }}
                                        className={cn(
                                          "min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                                          isDark ? "border-white/15 hover:bg-white/10 text-slate-300" : "border-slate-300 hover:bg-slate-100 text-slate-700"
                                        )}
                                      >
                                        Decline
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}

                              {item.type === 'follow_request' && (
                                <div className="flex items-center gap-1.5">
                                  {followRequestActions[item.id] === 'accepted' ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-emerald-400 bg-emerald-500/15" : "text-emerald-700 bg-emerald-50")}>
                                      Approved
                                    </span>
                                  ) : followRequestActions[item.id] === 'declined' ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-slate-400 bg-white/5" : "text-slate-600 bg-slate-100")}>
                                      Declined
                                    </span>
                                  ) : (followRequestsLoaded && item.requestId && !pendingFollowRequestIds.has(item.requestId)) ? (
                                    <span className={cn("px-2.5 py-1.5 rounded-xl text-xs font-semibold", isDark ? "text-slate-400 bg-white/5" : "text-slate-600 bg-slate-100")}>
                                      Processed
                                    </span>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        disabled={Boolean(pendingFollowRequestAction)}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleFollowRequestFromAlert(item.id, true, item.user, item.requestId);
                                        }}
                                        className="min-h-[44px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                                        style={{ background: BRAND_GRADIENT }}
                                      >
                                        Approve
                                      </button>
                                      <button
                                        type="button"
                                        disabled={Boolean(pendingFollowRequestAction)}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleFollowRequestFromAlert(item.id, false, item.user, item.requestId);
                                        }}
                                        className={cn(
                                          "min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                                          isDark ? "border-white/15 hover:bg-white/10 text-slate-300" : "border-slate-300 hover:bg-slate-100 text-slate-700"
                                        )}
                                      >
                                        Decline
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}

                              {item.type === 'follow' && item.user?.id && item.user.id !== user?.uid && (() => {
                                const targetId = item.user.id;
                                const fState = followStates[targetId] || {};
                                const isFollowingSender = Boolean(fState.isFollowing);
                                const isPendingSender = fState.requestStatus === 'pending';
                                const actionLoading = networkActionState[targetId] === 'loading';
                                const targetActor = {
                                  id: targetId,
                                  uid: targetId,
                                  displayName: item.user.name,
                                  username: item.user.username,
                                  photoURL: item.user.avatar,
                                };
                                return (
                                  <div onClick={(e) => e.stopPropagation()}>
                                    <FollowButton
                                      isFollowing={isFollowingSender}
                                      isFollower={true}
                                      requested={isPendingSender}
                                      loading={actionLoading}
                                      onFollow={() => {
                                        handleMarkRead(item.id);
                                        handleToggleFollow(targetActor, false);
                                      }}
                                      onUnfollow={() => handleToggleFollow(targetActor, true)}
                                      onCancelRequest={() => handleCancelFollowRequest(targetId)}
                                      theme={theme}
                                      size="sm"
                                    />
                                  </div>
                                );
                              })()}

                              {item.type === 'missed_call' && item.conversationId && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMarkRead(item.id);
                                    navigate(`/call/${item.conversationId}`);
                                  }}
                                  className="min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-opacity hover:opacity-95"
                                  style={{ background: BRAND_GRADIENT }}
                                >
                                  <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                                  <span>Call back</span>
                                </button>
                              )}

                              {item.type === 'mention' && item.commentQuote && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleNotificationClick(item);
                                  }}
                                  className={cn(
                                    "min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1 max-w-[150px] truncate transition-colors cursor-pointer",
                                    isDark ? "bg-white/5 border-white/10 text-slate-200 hover:bg-white/10" : "bg-slate-100 border-slate-200 text-slate-700"
                                  )}
                                >
                                  <span className="truncate">{item.commentQuote}</span>
                                  <ChevronRight className="w-3 h-3 shrink-0" />
                                </button>
                              )}

                              {item.thumbnail && (
                                <button
                                  type="button"
                                  aria-label={item.type === 'coin_gift' ? 'Open coin gift details' : 'Open notification preview'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (item.type === 'coin_gift') setGiftModal(item);
                                    else if (item.type?.includes('story')) {
                                      navigate('/stories', item.user?.id ? { state: { vibeUserId: item.user.id } } : undefined);
                                    } else if (item.actionUrl && String(item.actionUrl).startsWith('/sparks/')) {
                                      navigate(item.actionUrl);
                                    } else if (item.videoId || item.type?.includes('video') || item.type?.includes('spark')) {
                                      navigate(`/sparks/${item.postId || item.videoId}`);
                                    } else if (item.postId) {
                                      navigate(`/post/${item.postId}`);
                                    } else {
                                      navigate('/sparks');
                                    }
                                  }}
                                  className="w-12 h-12 rounded-xl overflow-hidden ring-1 ring-white/10 cursor-pointer shrink-0 relative group/thumb focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                                >
                                  <LazyImage
                                    src={item.thumbnail}
                                    alt="preview"
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover group-hover/thumb:scale-105 transition-transform duration-200"
                                  />
                                  {item.type === 'coin_gift' && (
                                    <div className="absolute inset-0 bg-slate-950/50 flex items-center justify-center">
                                      <Gift className="w-5 h-5 text-amber-300" />
                                    </div>
                                  )}
                                </button>
                              )}

                              {item.unread && (
                                <span
                                  aria-label="Unread notification"
                                  className="w-2.5 h-2.5 rounded-full shrink-0"
                                  style={{ background: BRAND_GRADIENT }}
                                />
                              )}

                              <button
                                type="button"
                                onClick={(e) => handleDeleteNotification(e, item.id)}
                                aria-label="Delete notification"
                                title="Delete notification"
                                className={cn(
                                  "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer shrink-0",
                                  isDark
                                    ? "text-slate-400 hover:text-rose-400 hover:bg-rose-500/10"
                                    : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                )}
                              >
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </section>
              );
            })}

            {hasOlder && filteredNotifications.length > 0 && (
              <div className="flex justify-center py-3">
                <button
                  type="button"
                  onClick={loadOlderNotifications}
                  disabled={loadingOlder}
                  className={cn(
                    "min-h-[44px] px-4 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-60",
                    isDark
                      ? "border-white/15 text-slate-200 hover:bg-white/5"
                      : "border-slate-300 text-slate-700 hover:bg-slate-100"
                  )}
                >
                  {loadingOlder ? 'Loading older notifications…' : 'Load older notifications'}
                </button>
              </div>
            )}

            {!notificationsLoading && notificationsResolved && notificationsError && (
              <ErrorState
                title="Could not load notifications"
                message={notificationsError}
                onRetry={() => {
                  setNotificationsError(null);
                  setNotificationsLoading(true);
                  setNotificationsResolved(false);
                  setStreamNonce((n) => n + 1);
                }}
              />
            )}

            {(notificationsLoading || !notificationsResolved) && filteredNotifications.length === 0 && (
              <NotificationsSkeleton isDark={isDark} count={6} />
            )}

            {notificationsLoading && filteredNotifications.length > 0 && (
              <TopAppLoadingBanner isAnimating={true} label="Refreshing notifications..." />
            )}

            {!notificationsLoading && notificationsResolved && !notificationsError && filteredNotifications.length === 0 && (
              <EmptyState
                title="No notifications found"
                description={`There are no notifications under the ${activeFilter} filter at this moment.`}
                icon={<Bell className="w-7 h-7" />}
                action={
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setActiveFilter('All');
                      setUnreadOnly(false);
                      setSearchQuery('');
                    }}
                  >
                    Reset Filters
                  </Button>
                }
              />
            )}
          </>
        )}
      </main>

      {/* Gift Detail Dialog */}
      <Dialog
        isOpen={Boolean(giftModal)}
        onClose={() => setGiftModal(null)}
        title="Creator Coin Gift!"
        size="sm"
      >
        <div className="text-center">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto mb-3 border border-amber-500/25">
            <Gift className="w-8 h-8" aria-hidden="true" />
          </div>
          <p className={cn("text-xs mt-1", isDark ? "text-slate-300" : "text-slate-600")}>
            {giftModal?.user?.name || 'A creator'}
            {Number.isFinite(giftModal?.amount)
              ? ` gifted you ${giftModal.amount} ARVDOUL Coins.`
              : ' sent you a Creator Coin Gift.'}
          </p>

          {Number.isFinite(giftModal?.amount) && (
            <div className="my-5 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center gap-3">
              <span className="text-3xl font-black text-amber-600 dark:text-amber-400 tabular-nums">
                +{giftModal.amount}
              </span>
              <span className={cn("text-xs font-bold uppercase tracking-wider", isDark ? "text-slate-300" : "text-slate-600")}>
                Coins
              </span>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setGiftModal(null)}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-semibold border border-slate-300 dark:border-white/15 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => {
                handleThankCreator(giftModal);
                setGiftModal(null);
              }}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl text-xs font-semibold text-white cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              Send Thank You
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
