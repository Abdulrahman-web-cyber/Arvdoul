import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
// src/screens/Profile/ConnectionsScreen.jsx
//
// Unified Connections Screen for Arvdoul Digital Nation.
// Unifies Followers, Following, Mutual Friends, and Owner Discover tabs with real backend telemetry,
// cursor pagination, and privacy capability governance.

import { Fragment, useState, useEffect, useCallback, useMemo, useRef, useDeferredValue } from "react";
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useLayoutChrome } from '../../context/LayoutChromeContext.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn } from '../../lib/utils';
import {
  Search,
  Users,
  UserCheck,
  UserPlus,
  ShieldCheck,
  MessageCircle,
  Lock,
  Loader2,
  X,
  Check,
  Clock,
  Inbox,
  UserX,
} from "lucide-react";
import FollowButton from '../../components/profile/FollowButton';
import ProfileAvatar from '../../components/profile/ProfileAvatar.jsx';
import { useProfileStore, patchCachedProfile } from '../../store/profileStore';
import { useShallow } from 'zustand/react/shallow';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { pickHandle, deriveHandle, resolveActorName } from '../../services/profileReadModel.js';
import { resolveCapabilities } from '../../services/profileCapabilityEngine';
import { getRankTitle, LEVEL_GATES } from "../../shared/levelConfig.cjs";
import { toast } from 'sonner';
import { ConnectionsSkeleton } from '../../components/UI/Skeleton.jsx';
import {
  patchWarmConnectionsFollow,
  readWarmConnections,
  writeWarmConnections,
  readWarmProfile,
  writeWarmProfile,
  readWarmPublicProfile,
  writeWarmPublicProfile,
} from '../../utils/localContentCache.js';
import { getUserService } from '../../services/userService.js';
import { socialGraphService } from '../../services/socialGraphService.js';
import { getStoryService } from '../../services/storyService.js';
import SponsoredPostCard from '../../components/Ads/SponsoredPostCard.jsx';
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';

const PAGE_SIZE = 30;

export default function ConnectionsScreen({ initialTab: propInitialTab }) {
  const { userId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { hasTopAppBar } = useLayoutChrome();
  const { blurEnabled } = useAdaptiveMaterial();
  const theme = (rawTheme === 'dark' || rawTheme === 'midnight')
    ? rawTheme
    : (resolvedTheme || (ctxIsDark ? 'dark' : 'light'));
  const isDark = Boolean(ctxIsDark || theme === 'dark' || theme === 'midnight');

  const confirm = useConfirm();
  const { user: authUser, userProfile, authInitialized } = useAuth();
  // AuthContext is the sole identity authority; persisted store data cannot
  // turn a signed-out viewer into an authenticated graph actor.
  const currentUser = authUser || null;
  const currentUserId = authUser?.uid || null;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;

  const rawRouteParam = userId ? String(userId).trim() : '';
  const targetUserId = !rawRouteParam || rawRouteParam.toLowerCase() === 'me'
    ? currentUserId
    : rawRouteParam.replace(/^@/, '').trim();
  const routeIsOwner = Boolean(
    currentUserId && (
      targetUserId === currentUserId ||
      (userProfile?.username &&
        targetUserId?.toLowerCase() === String(userProfile.username).replace(/^@/, '').toLowerCase())
    )
  );
  const targetKeyRef = useRef(targetUserId);
  const viewerUidRef = useRef(currentUserId);
  viewerUidRef.current = currentUserId;
  useEffect(() => {
    targetKeyRef.current = targetUserId;
    return () => {
      if (targetKeyRef.current === targetUserId) targetKeyRef.current = null;
    };
  }, [targetUserId]);

  const initialWarmSeed = useMemo(() => {
    if (!targetUserId) return null;
    const warmPub = !routeIsOwner ? readWarmPublicProfile(currentUserId, targetUserId) : null;
    const preUid = routeIsOwner && currentUserId
      ? currentUserId
      : (warmPub?.uid || warmPub?.id || targetUserId);
    const wc = preUid ? readWarmConnections(currentUserId || 'anon', preUid) : null;
    const capsOk = Boolean(
      routeIsOwner || (
        wc?.capabilities &&
        !wc.capabilities.isBlocked &&
        (wc.capabilities.canViewFollowers || wc.capabilities.canViewFollowing || wc.capabilities.canViewFriends)
      )
    );
    const seedProfile = routeIsOwner && currentUserId
      ? ((userProfile?.uid === currentUserId ? userProfile : null) || readWarmProfile(currentUserId))
      : warmPub;
    return {
      profile: seedProfile || null,
      conns: capsOk ? wc : null,
      caps: routeIsOwner ? { canViewFollowers: true, canViewFollowing: true, canViewFriends: true, canMessage: true } : (capsOk ? wc?.capabilities || null : null),
    };
  }, [targetUserId, routeIsOwner, currentUserId, userProfile]);

  const [targetProfile, setTargetProfile] = useState(() => initialWarmSeed?.profile || null);
  const resolvedTargetUid = targetProfile?.id || targetProfile?.uid || targetUserId;
  const isOwner = Boolean(currentUserId && (resolvedTargetUid === currentUserId || targetUserId === currentUserId));
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Lists & cursor pagination state (seeded from warm cache for instant frame-1 paint)
  const [followers, setFollowers] = useState(() => (Array.isArray(initialWarmSeed?.conns?.followers) ? initialWarmSeed.conns.followers : []));
  const [following, setFollowing] = useState(() => (Array.isArray(initialWarmSeed?.conns?.following) ? initialWarmSeed.conns.following : []));
  const [friends, setFriends] = useState(() => (Array.isArray(initialWarmSeed?.conns?.friends) ? initialWarmSeed.conns.friends : []));
  const [suggestions, setSuggestions] = useState(() => (Array.isArray(initialWarmSeed?.conns?.suggestions) ? initialWarmSeed.conns.suggestions : []));
  const [receivedFriendRequests, setReceivedFriendRequests] = useState(() => (Array.isArray(initialWarmSeed?.conns?.receivedFriendRequests) ? initialWarmSeed.conns.receivedFriendRequests : []));
  const [followRequests, setFollowRequests] = useState(() => (Array.isArray(initialWarmSeed?.conns?.followRequests) ? initialWarmSeed.conns.followRequests : []));
  const [viewerMutuals, setViewerMutuals] = useState([]);
  const [viewerMutualsTotal, setViewerMutualsTotal] = useState(0);
  const [viewerMutualsTruncated, setViewerMutualsTruncated] = useState(false);
  const [discoverLoaded, setDiscoverLoaded] = useState(() => Boolean(Array.isArray(initialWarmSeed?.conns?.suggestions) && initialWarmSeed.conns.suggestions.length > 0));
  const [requestBusyIds, setRequestBusyIds] = useState(() => new Set());
  const [sentFriendIds, setSentFriendIds] = useState(() => new Set());
  const [friendBusyIds, setFriendBusyIds] = useState(() => new Set());
  const [followBusyIds, setFollowBusyIds] = useState(() => new Set());
  const [vibeRingMap, setVibeRingMap] = useState(() => new Map());
  const vibeRingCheckedRef = useRef(new Set());
  const listsRef = useRef({
    followers: [],
    following: [],
    friends: [],
    suggestions: [],
    receivedFriendRequests: [],
    followRequests: [],
  });
  listsRef.current = {
    followers,
    following,
    friends,
    suggestions,
    receivedFriendRequests,
    followRequests,
  };

  const [cursors, setCursors] = useState({ followers: null, following: null, friends: null });
  const [hasMore, setHasMore] = useState({ followers: false, following: false, friends: false });
  const [loadingMoreTab, setLoadingMoreTab] = useState(null);

  const ownerProfile = isOwner && userProfile?.uid === currentUserId ? userProfile : null;
  const ownerProfileRef = useRef(ownerProfile);
  ownerProfileRef.current = ownerProfile;
  const rawLvl = targetProfile?.level ?? (isOwner ? (ownerProfile?.level ?? currentUser?.level) : null);
  const effectiveLevel = rawLvl != null && Number.isFinite(Number(rawLvl)) ? Number(rawLvl) : null;
  const isCreatorOrAdvanced = Boolean(
    targetProfile?.isCreator ||
    ((isOwner && userProfile?.isCreator) && userProfile?.uid === currentUserId) ||
    effectiveLevel === null ||
    effectiveLevel >= LEVEL_GATES.publicFollowers
  );

  const derivedInitialTab = useMemo(() => {
    if (propInitialTab) return propInitialTab;
    const searchTab = new URLSearchParams(location.search).get('tab')?.toLowerCase();
    if (searchTab && ['followers', 'following', 'friends', 'discover', 'requests'].includes(searchTab)) {
      if (searchTab === 'requests' && !isOwner) return isCreatorOrAdvanced ? 'followers' : 'friends';
      return searchTab;
    }
    const pathname = location.pathname.toLowerCase();
    if (pathname.includes('/following')) return 'following';
    if (pathname.includes('/followers')) return 'followers';
    if (pathname.includes('/friends')) return 'friends';
    if (pathname.includes('/discover')) return 'discover';
    return isCreatorOrAdvanced ? 'followers' : 'friends';
  }, [propInitialTab, location.pathname, location.search, isCreatorOrAdvanced, isOwner]);

  const [activeTab, setActiveTab] = useState(propInitialTab || derivedInitialTab);
  const [loading, setLoading] = useState(() => {
    const wc = initialWarmSeed?.conns;
    const tab = propInitialTab || derivedInitialTab;
    if (!wc) return true;
    return !(
      (tab === 'followers' && Array.isArray(wc.followers) && wc.followers.length > 0) ||
      (tab === 'following' && Array.isArray(wc.following) && wc.following.length > 0) ||
      (tab === 'friends' && Array.isArray(wc.friends) && wc.friends.length > 0) ||
      (tab === 'discover' && Array.isArray(wc.suggestions) && wc.suggestions.length > 0) ||
      (tab === 'requests' && ((Array.isArray(wc.receivedFriendRequests) && wc.receivedFriendRequests.length > 0) || (Array.isArray(wc.followRequests) && wc.followRequests.length > 0)))
    );
  });
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [tabErrors, setTabErrors] = useState({ followers: null, following: null, friends: null, discover: null, requests: null });
  // Capability map resolved once from the engine. Each tab has its own scope
  // (`followersList` / `followingList` / `friendsList`), so a viewer denied one
  // list must not reach another through a shared screen-level gate.
  const [capabilities, setCapabilities] = useState(() => initialWarmSeed?.caps || null);
  const lastRouteSyncKeyRef = useRef('');
  const loadedTabsRef = useRef(new Set());
  const lazyLoadGenRef = useRef(0);
  const sentFriendLoadedRef = useRef(false);
  const [loadingTab, setLoadingTab] = useState(null);
  const [initialResolved, setInitialResolved] = useState(false);

  const persistWarmPatch = useCallback((patch, targetIdOverride = null) => {
    const viewerKey = currentUserId || 'anon';
    const targetKey = targetIdOverride || (routeIsOwner && currentUserId ? currentUserId : resolvedTargetUid);
    if (!targetKey || !patch || typeof patch !== 'object') return;
    const latest = readWarmConnections(viewerKey, targetKey) || {};
    writeWarmConnections(viewerKey, targetKey, { ...latest, ...patch });
  }, [currentUserId, routeIsOwner, resolvedTargetUid]);

  const applyOwnerCountDeltas = useCallback(({ followerDelta = 0, followingDelta = 0, friendDelta = 0 } = {}) => {
    if (!currentUserId) return;
    if (!followerDelta && !followingDelta && !friendDelta) return;
    const storeState = useProfileStore.getState();
    const prof = storeState.profile;
    const nextCounts = {};
    if (prof && (prof.uid === currentUserId || prof.id === currentUserId)) {
      if (followerDelta && typeof prof.followerCount === 'number' && Number.isFinite(prof.followerCount)) {
        nextCounts.followerCount = Math.max(0, prof.followerCount + followerDelta);
      }
      if (followingDelta && typeof prof.followingCount === 'number' && Number.isFinite(prof.followingCount)) {
        nextCounts.followingCount = Math.max(0, prof.followingCount + followingDelta);
      }
      if (friendDelta && typeof prof.friendCount === 'number' && Number.isFinite(prof.friendCount)) {
        nextCounts.friendCount = Math.max(0, prof.friendCount + friendDelta);
      }
      if (Object.keys(nextCounts).length > 0) {
        useProfileStore.setState((s) => ({
          profile: s.profile ? { ...s.profile, ...nextCounts } : s.profile,
          ...(nextCounts.friendCount !== undefined ? { friendCount: nextCounts.friendCount } : {}),
        }));
      }
    } else if (friendDelta && typeof storeState.friendCount === 'number' && Number.isFinite(storeState.friendCount)) {
      useProfileStore.setState({ friendCount: Math.max(0, storeState.friendCount + friendDelta) });
    }

    setTargetProfile((prev) => {
      if (!prev || (prev.uid !== currentUserId && prev.id !== currentUserId)) return prev;
      const patched = { ...prev };
      let changed = false;
      if (followerDelta && typeof prev.followerCount === 'number' && Number.isFinite(prev.followerCount)) {
        patched.followerCount = Math.max(0, prev.followerCount + followerDelta);
        patched.followersCount = patched.followerCount;
        changed = true;
      }
      if (followingDelta && typeof prev.followingCount === 'number' && Number.isFinite(prev.followingCount)) {
        patched.followingCount = Math.max(0, prev.followingCount + followingDelta);
        changed = true;
      }
      if (friendDelta) {
        const baseFriend = Number.isFinite(Number(prev.friendCount))
          ? Number(prev.friendCount)
          : (Number.isFinite(Number(storeState.friendCount)) ? Number(storeState.friendCount) : null);
        if (baseFriend !== null) {
          patched.friendCount = Math.max(0, baseFriend + friendDelta);
          patched.friendsCount = patched.friendCount;
          changed = true;
        }
      }
      return changed ? patched : prev;
    });

    const warmProf = readWarmProfile(currentUserId);
    if (warmProf) {
      const nextWarm = { ...warmProf };
      if (followerDelta && typeof warmProf.followerCount === 'number') {
        nextWarm.followerCount = Math.max(0, warmProf.followerCount + followerDelta);
        nextWarm.followersCount = nextWarm.followerCount;
      }
      if (followingDelta && typeof warmProf.followingCount === 'number') {
        nextWarm.followingCount = Math.max(0, warmProf.followingCount + followingDelta);
      }
      if (friendDelta && typeof warmProf.friendCount === 'number') {
        nextWarm.friendCount = Math.max(0, warmProf.friendCount + friendDelta);
      }
      writeWarmProfile(currentUserId, nextWarm);
      patchCachedProfile(currentUserId, nextCounts);
    } else if (Object.keys(nextCounts).length > 0) {
      patchCachedProfile(currentUserId, nextCounts);
    }
  }, [currentUserId]);

  const syncOwnerFriendCount = useCallback((loadedFriends, hasMoreFriends) => {
    if (!currentUserId || !Array.isArray(loadedFriends)) return;
    const storeState = useProfileStore.getState();
    const existing = Number.isFinite(Number(storeState.friendCount)) ? Number(storeState.friendCount) : null;
    // A partial page is not a total. Writing the loaded length while more
    // pages remain (or guessing `max(existing, loaded)`) undercounts the real
    // graph and turns a capped list into a fabricated number.
    if (hasMoreFriends) return;
    const nextCount = loadedFriends.length;
    setTargetProfile((prev) => {
      if (!prev || (prev.uid !== currentUserId && prev.id !== currentUserId)) return prev;
      if (prev.friendCount === nextCount) return prev;
      return { ...prev, friendCount: nextCount, friendsCount: nextCount };
    });
    if (existing !== nextCount || (storeState.profile && storeState.profile.friendCount !== nextCount)) {
      useProfileStore.setState((s) => ({
        friendCount: nextCount,
        profile: s.profile && (s.profile.uid === currentUserId || s.profile.id === currentUserId)
          ? { ...s.profile, friendCount: nextCount, friendsCount: nextCount }
          : s.profile,
      }));
      const warmProf = readWarmProfile(currentUserId);
      if (warmProf) {
        writeWarmProfile(currentUserId, { ...warmProf, friendCount: nextCount, friendsCount: nextCount });
      }
      patchCachedProfile(currentUserId, { friendCount: nextCount, friendsCount: nextCount });
    }
  }, [currentUserId]);

  useEffect(() => {
    const syncKey = `${propInitialTab || ''}|${location.pathname}|${location.search}|${routeIsOwner ? '1' : '0'}`;
    if (lastRouteSyncKeyRef.current === syncKey) return;
    lastRouteSyncKeyRef.current = syncKey;

    if (propInitialTab) {
      setActiveTab(propInitialTab);
      return;
    }
    const searchTab = new URLSearchParams(location.search).get('tab')?.toLowerCase();
    if (searchTab && ['followers', 'following', 'friends', 'discover', 'requests'].includes(searchTab)) {
      if (searchTab !== 'requests' || routeIsOwner) {
        setActiveTab(searchTab);
        return;
      }
    }
    const pathname = location.pathname.toLowerCase();
    if (pathname.includes('/following')) setActiveTab('following');
    else if (pathname.includes('/followers')) setActiveTab('followers');
    else if (pathname.includes('/friends')) setActiveTab('friends');
    else if (pathname.includes('/discover')) setActiveTab('discover');
    else setActiveTab(derivedInitialTab);
  }, [propInitialTab, location.pathname, location.search, routeIsOwner, derivedInitialTab]);

  const { follow, unfollow, cancelFollowRequest } = useProfileStore(useShallow((state) => ({
    follow: state.follow,
    unfollow: state.unfollow,
    cancelFollowRequest: state.cancelFollowRequest,
  })));
  const storeFriendCount = useProfileStore((state) => state.friendCount);

  const hydrateFollowStates = useCallback(async (userService, lists) => {
    const rows = lists.flat();
    const allIds = [...new Set(
      rows
        .filter((u) => !u?.isMutualFriend && (typeof u?.isFollowing !== 'boolean' || typeof u?.isFollower !== 'boolean'))
        .map((u) => u?.id || u?.uid)
        .filter((id) => id && id !== currentUserId)
    )];
    let followStates = new Map();
    if (currentUserId && allIds.length) {
      try {
        followStates = await userService.getFollowStates(currentUserId, allIds);
      } catch (err) {
        __log.warn('Pagination follow-state hydration failed; preserving row states:', err?.message);
      }
    }
    return (list) => list.map((u) => {
      const id = u?.id || u?.uid;
      const s = followStates instanceof Map ? followStates.get(id) : followStates?.[id];
      return {
        ...u,
        isFollowing: s ? Boolean(s.isFollowing) : Boolean(u?.isFollowing),
        isFollower: s ? Boolean(s.isFollower) : Boolean(u?.isFollower),
        isMutualFriend: s ? Boolean(s.isMutualFriend) : Boolean(u?.isMutualFriend),
        requestStatus: s?.requestStatus ?? u?.requestStatus ?? null,
      };
    });
  }, [currentUserId]);

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const fetchTabSlice = useCallback(async ({
    tab,
    userService,
    resolvedUid,
    resolvedIsOwner,
    caps,
    hasWarmConns,
    warmConns,
  }) => {
    const canViewFollowers = resolvedIsOwner || Boolean(caps?.canViewFollowers);
    const canViewFollowing = resolvedIsOwner || Boolean(caps?.canViewFollowing);
    const canViewFriends = resolvedIsOwner || Boolean(caps?.canViewFriends);
    const extraTargetOpt = resolvedUid !== targetUserId ? { targetUid: resolvedUid } : {};

    if (tab === 'followers') {
      const followersPromise = canViewFollowers
        ? userService.getFollowers(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, ...extraTargetOpt })
        : Promise.resolve({ followers: [] });
      const [followersRes] = await Promise.allSettled([followersPromise]);
      if (followersRes.status === 'rejected') {
        const hasWarm = Boolean(hasWarmConns && Array.isArray(warmConns?.followers) && warmConns.followers.length > 0);
        return { tab, rejected: followersRes.reason, hasWarm, list: hasWarm ? warmConns.followers : [] };
      }
      const val = followersRes.value;
      const list = val?.followers || [];
      return {
        tab,
        list,
        nextCursor: val?.nextCursor || null,
        hasMore: Boolean(val?.hasMore && val?.nextCursor),
      };
    }

    if (tab === 'following') {
      const followingPromise = canViewFollowing
        ? userService.getFollowing(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, ...extraTargetOpt })
        : Promise.resolve({ following: [] });
      const [followingRes] = await Promise.allSettled([followingPromise]);
      if (followingRes.status === 'rejected') {
        const hasWarm = Boolean(hasWarmConns && Array.isArray(warmConns?.following) && warmConns.following.length > 0);
        return { tab, rejected: followingRes.reason, hasWarm, list: hasWarm ? warmConns.following : [] };
      }
      const val = followingRes.value;
      const list = val?.following || val?.friends || [];
      return {
        tab,
        list,
        nextCursor: val?.nextCursor || null,
        hasMore: Boolean(val?.hasMore && val?.nextCursor),
      };
    }

    if (tab === 'friends') {
      const friendsPromise = canViewFriends
        ? userService.getFriends(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, ...extraTargetOpt })
        : Promise.resolve({ friends: [] });
      const mutualsPromise = (!resolvedIsOwner && currentUserId && canViewFriends && typeof userService.getMutualFriends === 'function')
        ? userService.getMutualFriends(currentUserId, resolvedUid).catch(() => null)
        : Promise.resolve(null);
      const [friendsRes, mutualsRes] = await Promise.allSettled([friendsPromise, mutualsPromise]);
      const mutualVal = mutualsRes.status === 'fulfilled' ? mutualsRes.value : null;
      const mutualList = Array.isArray(mutualVal) ? mutualVal : (mutualVal?.mutualFriends || []);
      const mutualTotal = Number.isFinite(Number(mutualVal?.totalCount)) ? Number(mutualVal.totalCount) : mutualList.length;
      const mutualTruncated = Boolean(mutualVal?.truncated);

      if (friendsRes.status === 'rejected') {
        const hasWarm = Boolean(hasWarmConns && Array.isArray(warmConns?.friends) && warmConns.friends.length > 0);
        return {
          tab,
          rejected: friendsRes.reason,
          hasWarm,
          list: hasWarm ? warmConns.friends : [],
          viewerMutuals: mutualList,
          viewerMutualsTotal: mutualTotal,
          viewerMutualsTruncated: mutualTruncated,
        };
      }
      const val = friendsRes.value;
      const list = val?.mutualFriends || val?.friends || [];
      return {
        tab,
        list,
        nextCursor: val?.nextCursor || null,
        hasMore: Boolean(val?.hasMore && val?.nextCursor),
        viewerMutuals: mutualList,
        viewerMutualsTotal: mutualTotal,
        viewerMutualsTruncated: mutualTruncated,
      };
    }

    if (tab === 'discover') {
      const discoverPromise = resolvedIsOwner && currentUserId && typeof userService.getFriendRecommendations === 'function'
        ? userService.getFriendRecommendations(currentUserId, 20)
        : Promise.resolve({ recommendations: [] });
      const sentRequestsPromise = resolvedIsOwner && currentUserId && !sentFriendLoadedRef.current && typeof userService.getFriendRequests === 'function'
        ? userService.getFriendRequests(currentUserId, 'sent').catch(() => ({ requests: [] }))
        : Promise.resolve(null);
      const [discoverRes, sentReqRes] = await Promise.allSettled([discoverPromise, sentRequestsPromise]);
      const sentReqs = sentReqRes.status === 'fulfilled' && sentReqRes.value
        ? (Array.isArray(sentReqRes.value) ? sentReqRes.value : sentReqRes.value?.requests || [])
        : null;
      if (discoverRes.status === 'rejected') {
        const hasWarm = Boolean(hasWarmConns && Array.isArray(warmConns?.suggestions) && warmConns.suggestions.length > 0);
        return { tab, rejected: discoverRes.reason, hasWarm, list: hasWarm ? warmConns.suggestions : [], sentReqs };
      }
      const list = discoverRes.value?.recommendations || discoverRes.value?.suggestions || [];
      return { tab, list, sentReqs };
    }

    if (tab === 'requests') {
      const receivedRequestsPromise = resolvedIsOwner && currentUserId && typeof userService.getFriendRequests === 'function'
        ? userService.getFriendRequests(currentUserId, 'received')
        : Promise.resolve({ requests: [] });
      const followRequestsPromise = resolvedIsOwner && currentUserId && typeof userService.getFollowRequests === 'function'
        ? userService.getFollowRequests(currentUserId)
        : Promise.resolve({ requests: [] });
      const [receivedReqRes, followReqRes] = await Promise.allSettled([receivedRequestsPromise, followRequestsPromise]);
      const bothRejected = receivedReqRes.status === 'rejected' && followReqRes.status === 'rejected';
      const hasWarmFriendReqs = Boolean(hasWarmConns && Array.isArray(warmConns?.receivedFriendRequests) && warmConns.receivedFriendRequests.length > 0);
      const hasWarmFollowReqs = Boolean(hasWarmConns && Array.isArray(warmConns?.followRequests) && warmConns.followRequests.length > 0);
      if (bothRejected) {
        return {
          tab,
          rejected: receivedReqRes.reason || followReqRes.reason,
          hasWarm: hasWarmFriendReqs || hasWarmFollowReqs,
          incomingFriendReqs: hasWarmFriendReqs ? warmConns.receivedFriendRequests : [],
          incomingFollowReqs: hasWarmFollowReqs ? warmConns.followRequests : [],
        };
      }
      const incomingFriendReqs = receivedReqRes.status === 'fulfilled'
        ? (Array.isArray(receivedReqRes.value) ? receivedReqRes.value : receivedReqRes.value?.requests || [])
        : (hasWarmFriendReqs ? warmConns.receivedFriendRequests : []);
      const incomingFollowReqs = followReqRes.status === 'fulfilled'
        ? (Array.isArray(followReqRes.value) ? followReqRes.value : followReqRes.value?.requests || [])
        : (hasWarmFollowReqs ? warmConns.followRequests : []);
      return { tab, incomingFriendReqs, incomingFollowReqs };
    }

    return { tab, list: [] };
  }, [targetUserId, currentUserId]);

  // Load target profile, capabilities, and ONLY the active tab immediately.
  // Unselected tabs lazy-load on first selection to eliminate burst reads.
  useEffect(() => {
    let isMounted = true;
    loadedTabsRef.current = new Set();
    sentFriendLoadedRef.current = false;
    lazyLoadGenRef.current += 1;
    setInitialResolved(false);

    const loadData = async () => {
      if (!authInitialized) {
        setLoading(true);
        return;
      }
      if (!targetUserId) {
        setLoading(false);
        return;
      }
      const storeSnapshot = useProfileStore.getState();
      const storeProfile = storeSnapshot?.profile || null;
      const cleanParamLower = String(targetUserId || '').replace(/^@/, '').toLowerCase();
      const storeMatchesTarget = Boolean(
        storeProfile && (
          storeProfile.uid === targetUserId ||
          storeProfile.id === targetUserId ||
          (storeProfile.username && String(storeProfile.username).replace(/^@/, '').toLowerCase() === cleanParamLower)
        )
      );
      const warmPubProfile = !routeIsOwner ? readWarmPublicProfile(currentUserId, targetUserId) : null;
      const preResolvedTargetUid = routeIsOwner && currentUserId
        ? currentUserId
        : (storeMatchesTarget ? (storeProfile.uid || storeProfile.id) : (warmPubProfile?.uid || warmPubProfile?.id || targetUserId));
      const warmConnsKey = routeIsOwner && currentUserId ? currentUserId : preResolvedTargetUid;
      const warmConns = warmConnsKey
        ? readWarmConnections(currentUserId || 'anon', warmConnsKey)
        : null;
      const warmPublicCapsOk = Boolean(
        routeIsOwner || (
          warmConns?.capabilities &&
          !warmConns.capabilities.isBlocked &&
          (warmConns.capabilities.canViewFollowers || warmConns.capabilities.canViewFollowing || warmConns.capabilities.canViewFriends)
        )
      );
      const usableWarmConns = warmPublicCapsOk ? warmConns : null;
      const requestedInitialTab = activeTabRef.current;
      const warmHasListForTab = Boolean(
        usableWarmConns && (
          (requestedInitialTab === 'followers' && Array.isArray(usableWarmConns.followers) && usableWarmConns.followers.length > 0) ||
          (requestedInitialTab === 'following' && Array.isArray(usableWarmConns.following) && usableWarmConns.following.length > 0) ||
          (requestedInitialTab === 'friends' && Array.isArray(usableWarmConns.friends) && usableWarmConns.friends.length > 0) ||
          (requestedInitialTab === 'discover' && Array.isArray(usableWarmConns.suggestions) && usableWarmConns.suggestions.length > 0) ||
          (requestedInitialTab === 'requests' && ((Array.isArray(usableWarmConns.receivedFriendRequests) && usableWarmConns.receivedFriendRequests.length > 0) || (Array.isArray(usableWarmConns.followRequests) && usableWarmConns.followRequests.length > 0)))
        )
      );
      const hasWarmConns = Boolean(
        usableWarmConns && (
          (Array.isArray(usableWarmConns.followers) && usableWarmConns.followers.length > 0) ||
          (Array.isArray(usableWarmConns.following) && usableWarmConns.following.length > 0) ||
          (Array.isArray(usableWarmConns.friends) && usableWarmConns.friends.length > 0) ||
          (Array.isArray(usableWarmConns.suggestions) && usableWarmConns.suggestions.length > 0) ||
          (Array.isArray(usableWarmConns.receivedFriendRequests) && usableWarmConns.receivedFriendRequests.length > 0) ||
          (Array.isArray(usableWarmConns.followRequests) && usableWarmConns.followRequests.length > 0)
        )
      );

      setPermissionDenied(false);
      setLoadError(null);
      setTabErrors({ followers: null, following: null, friends: null, discover: null, requests: null });
      setViewerMutuals([]);
      setViewerMutualsTotal(0);
      setViewerMutualsTruncated(false);
      setDiscoverLoaded(Boolean(hasWarmConns && Array.isArray(usableWarmConns?.suggestions) && usableWarmConns.suggestions.length > 0));

      const immediateSeedProfile = routeIsOwner && currentUserId
        ? (ownerProfileRef.current || (storeMatchesTarget ? storeProfile : null) || readWarmProfile(currentUserId))
        : ((storeMatchesTarget ? storeProfile : null) || warmPubProfile || null);

      if (hasWarmConns) {
        setFollowers(Array.isArray(usableWarmConns.followers) ? usableWarmConns.followers : []);
        setFollowing(Array.isArray(usableWarmConns.following) ? usableWarmConns.following : []);
        setFriends(Array.isArray(usableWarmConns.friends) ? usableWarmConns.friends : []);
        setSuggestions(Array.isArray(usableWarmConns.suggestions) ? usableWarmConns.suggestions : []);
        setReceivedFriendRequests(Array.isArray(usableWarmConns.receivedFriendRequests) ? usableWarmConns.receivedFriendRequests : []);
        setFollowRequests(Array.isArray(usableWarmConns.followRequests) ? usableWarmConns.followRequests : []);
        setCapabilities(
          routeIsOwner
            ? { canViewFollowers: true, canViewFollowing: true, canViewFriends: true, canMessage: true }
            : usableWarmConns.capabilities
        );
        if (immediateSeedProfile) setTargetProfile(immediateSeedProfile);
        setLoading(!warmHasListForTab);
      } else {
        setLoading(true);
        // Route changes must not display the previous target's social graph
        // while the next profile and its permissions are being resolved.
        setTargetProfile(immediateSeedProfile || null);
        setCapabilities(null);
        setFollowers([]);
        setFollowing([]);
        setFriends([]);
        setSuggestions([]);
        setReceivedFriendRequests([]);
        setFollowRequests([]);
        setCursors({ followers: null, following: null, friends: null });
        setHasMore({ followers: false, following: false, friends: false });
      }

      try {
        const userService = getUserService();
        const currentRequestedTab = activeTabRef.current;

        let profile = null;
        let preloadedSlice = null;
        let preloadedRel = undefined;

        if (routeIsOwner && currentUserId) {
          const seedWarm = readWarmProfile(currentUserId);
          const liveUser = currentUserRef.current;
          const seedProfile = immediateSeedProfile || seedWarm || {
            uid: currentUserId,
            id: currentUserId,
            displayName: liveUser?.displayName || null,
            username: liveUser?.username || null,
            photoURL: liveUser?.photoURL || null,
            level: liveUser?.level ?? null,
            isCreator: Boolean(liveUser?.isCreator),
          };
          const ownerCaps = { canViewFollowers: true, canViewFollowing: true, canViewFriends: true, canMessage: true };
          const ownerInitialTab = ['followers', 'following', 'friends', 'requests', 'discover'].includes(currentRequestedTab)
            ? currentRequestedTab
            : (isCreatorOrAdvanced ? 'followers' : 'friends');

          const [profileRes, sliceRes] = await Promise.allSettled([
            userService.getUserProfile(targetUserId, currentUserId),
            fetchTabSlice({
              tab: ownerInitialTab,
              userService,
              resolvedUid: currentUserId,
              resolvedIsOwner: true,
              caps: ownerCaps,
              hasWarmConns,
              warmConns: usableWarmConns,
            }),
          ]);
          if (!isMounted) return;
          if (profileRes.status === 'fulfilled') {
            profile = profileRes.value;
          } else {
            __log.warn('Owner profile fetch failed in ConnectionsScreen, using local owner fallback:', profileRes.reason?.message || profileRes.reason);
          }
          if (!profile) {
            profile = seedProfile;
          }
          if (sliceRes.status === 'fulfilled') {
            preloadedSlice = { initialFetchTab: ownerInitialTab, slice: sliceRes.value };
          }
        } else {
          const looksLikeUid = Boolean(preResolvedTargetUid && (preResolvedTargetUid !== targetUserId || !String(targetUserId).includes(' ')));
          const canParallelRel = Boolean(currentUserId && looksLikeUid && preResolvedTargetUid !== currentUserId);
          const canParallelSlice = Boolean(
            warmPublicCapsOk &&
            usableWarmConns?.capabilities &&
            ['followers', 'following', 'friends'].includes(currentRequestedTab) &&
            (
              (currentRequestedTab === 'followers' && usableWarmConns.capabilities.canViewFollowers) ||
              (currentRequestedTab === 'following' && usableWarmConns.capabilities.canViewFollowing) ||
              (currentRequestedTab === 'friends' && usableWarmConns.capabilities.canViewFriends)
            )
          );
          const [profRes, relRes, pubSliceRes] = await Promise.allSettled([
            userService.getUserProfile(targetUserId, currentUserId),
            canParallelRel ? userService.getRelationshipState(currentUserId, preResolvedTargetUid) : Promise.resolve(undefined),
            canParallelSlice
              ? fetchTabSlice({
                  tab: currentRequestedTab,
                  userService,
                  resolvedUid: preResolvedTargetUid,
                  resolvedIsOwner: false,
                  caps: usableWarmConns.capabilities,
                  hasWarmConns,
                  warmConns: usableWarmConns,
                })
              : Promise.resolve(null),
          ]);
          if (!isMounted) return;
          if (profRes.status === 'rejected') throw profRes.reason;
          profile = profRes.value;
          if (profile && !profile.isBlocked) {
            writeWarmPublicProfile(currentUserId, targetUserId, profile);
          }
          if (relRes.status === 'fulfilled') {
            preloadedRel = relRes.value;
          }
          if (pubSliceRes.status === 'fulfilled' && pubSliceRes.value) {
            preloadedSlice = {
              initialFetchTab: currentRequestedTab,
              preResolvedUid: preResolvedTargetUid,
              slice: pubSliceRes.value,
            };
          }
        }

        const resolvedProfile = profile;
        if (!resolvedProfile) {
          setPermissionDenied(true);
          return;
        }

        const resolvedUid = resolvedProfile.id || resolvedProfile.uid || targetUserId;
        const resolvedIsOwner = Boolean(currentUserId && resolvedUid === currentUserId);
        const rel = currentUserId && !resolvedIsOwner
          ? (preloadedRel !== undefined && resolvedUid === preResolvedTargetUid
              ? preloadedRel
              : await userService.getRelationshipState(currentUserId, resolvedUid))
          : { isOwner: resolvedIsOwner };

        if (!isMounted) return;
        if (currentUserId && !resolvedIsOwner && !rel) {
          if (isMounted) setPermissionDenied(true);
          return;
        }

        if (isMounted) {
          setTargetProfile(resolvedProfile);
        }

        const caps = resolveCapabilities({
          viewer: currentUserRef.current,
          target: resolvedProfile,
          relationship: rel || {},
        });
        const canViewFollowers = resolvedIsOwner || Boolean(caps.canViewFollowers);
        const canViewFollowing = resolvedIsOwner || Boolean(caps.canViewFollowing);
        const canViewFriends = resolvedIsOwner || Boolean(caps.canViewFriends);
        const mergedCaps = { ...caps, canViewFollowers, canViewFollowing, canViewFriends };

        if (isMounted) {
          setCapabilities(mergedCaps);
        }

        if (!resolvedIsOwner && !canViewFollowers && !canViewFollowing && !canViewFriends) {
          setPermissionDenied(true);
          return;
        }

        const rawTabLvl = resolvedProfile?.level;
        const parsedLvl = rawTabLvl != null && Number.isFinite(Number(rawTabLvl)) ? Number(rawTabLvl) : null;
        const tabUnlocked = Boolean(
          resolvedIsOwner ||
          resolvedProfile?.isCreator ||
          parsedLvl === null ||
          parsedLvl >= LEVEL_GATES.publicFollowers
        );
        const allowedOnMount = {
          followers: tabUnlocked && canViewFollowers,
          following: tabUnlocked && canViewFollowing,
          friends: canViewFriends,
          requests: resolvedIsOwner,
          discover: resolvedIsOwner,
        };
        const initialFetchTab = allowedOnMount[currentRequestedTab]
          ? currentRequestedTab
          : (['followers', 'following', 'friends', 'requests', 'discover'].find((k) => allowedOnMount[k]) || 'friends');

        const slice = preloadedSlice &&
          preloadedSlice.initialFetchTab === initialFetchTab &&
          (!preloadedSlice.preResolvedUid || preloadedSlice.preResolvedUid === resolvedUid) &&
          allowedOnMount[initialFetchTab]
          ? preloadedSlice.slice
          : await fetchTabSlice({
            tab: initialFetchTab,
            userService,
            resolvedUid,
            resolvedIsOwner,
            caps: mergedCaps,
            hasWarmConns,
            warmConns: usableWarmConns,
          });
        if (!isMounted) return;

        if (slice.rejected) {
          const code = slice.rejected?.code || '';
          const denied = code === 'permission-denied' || code === 'functions/permission-denied';
          if (!resolvedIsOwner && denied && !canViewFollowers && !canViewFollowing && !canViewFriends) {
            setPermissionDenied(true);
            return;
          }
          if (!slice.hasWarm) {
            const rawMsg = String(slice.rejected?.message || '');
            const lowerMsg = rawMsg.toLowerCase();
            const safeMsg = lowerMsg.includes('timeout') || lowerMsg.includes('deadline-exceeded')
              ? 'Connection is slow — tap Retry to reload.'
              : lowerMsg.includes('index')
                ? 'Connections are syncing — tap Retry in a moment.'
                : (rawMsg || `Could not load ${initialFetchTab}.`);
            setTabErrors((prev) => ({
              ...prev,
              [initialFetchTab]: safeMsg,
            }));
          }
        } else {
          loadedTabsRef.current.add(initialFetchTab);
        }

        if (resolvedIsOwner && currentUserId && initialFetchTab !== 'friends' && resolvedProfile?.friendCount == null && useProfileStore.getState().friendCount == null) {
          void socialGraphService.getFriendCount(currentUserId)
            .then((fc) => {
              if (!isMounted || typeof fc !== 'number') return;
              setTargetProfile((prev) => (
                prev && (prev.uid === currentUserId || prev.id === currentUserId)
                  ? { ...prev, friendCount: fc, friendsCount: fc }
                  : prev
              ));
              useProfileStore.setState((s) => ({
                friendCount: fc,
                profile: s.profile && (s.profile.uid === currentUserId || s.profile.id === currentUserId)
                  ? { ...s.profile, friendCount: fc, friendsCount: fc }
                  : s.profile,
              }));
              const warmProf = readWarmProfile(currentUserId);
              if (warmProf) {
                writeWarmProfile(currentUserId, { ...warmProf, friendCount: fc, friendsCount: fc });
              }
            })
            .catch((err) => __log.warn('ConnectionsScreen: friendCount refresh failed:', err?.message));
        }

        const needsFollowHydration = Array.isArray(slice.list) && slice.list.some(
          (u) => !u?.isMutualFriend && (typeof u?.isFollowing !== 'boolean' || typeof u?.isFollower !== 'boolean')
        );
        const withState = needsFollowHydration
          ? await hydrateFollowStates(userService, [slice.list])
          : (list) => list;
        if (!isMounted) return;

        if (resolvedIsOwner && currentUserId && !sentFriendLoadedRef.current && initialFetchTab !== 'discover' && typeof userService.getFriendRequests === 'function') {
          userService.getFriendRequests(currentUserId, 'sent', { hydrateProfiles: false })
            .then((sentRes) => {
              if (!isMounted) return;
              sentFriendLoadedRef.current = true;
              const arr = Array.isArray(sentRes) ? sentRes : sentRes?.requests || [];
              setSentFriendIds(new Set(arr.map((r) => r.toUserId).filter(Boolean)));
            })
            .catch(logIgnored('src/screens/Profile/ConnectionsScreen.jsx:519'));
        }

        if (resolvedIsOwner && currentUserId && initialFetchTab !== 'requests') {
          Promise.allSettled([
            typeof userService.getFriendRequests === 'function'
              ? userService.getFriendRequests(currentUserId, 'received', { hydrateProfiles: false })
              : Promise.resolve({ requests: [] }),
            typeof userService.getFollowRequests === 'function'
              ? userService.getFollowRequests(currentUserId, { hydrateProfiles: false })
              : Promise.resolve({ requests: [] }),
          ]).then(([frRes, flRes]) => {
            if (!isMounted) return;
            const nextFriendReqs = frRes.status === 'fulfilled'
              ? (Array.isArray(frRes.value) ? frRes.value : frRes.value?.requests || [])
              : null;
            const nextFollowReqs = flRes.status === 'fulfilled'
              ? (Array.isArray(flRes.value) ? flRes.value : flRes.value?.requests || [])
              : null;
            if (nextFriendReqs) setReceivedFriendRequests(nextFriendReqs);
            if (nextFollowReqs) setFollowRequests(nextFollowReqs);
          }).catch(logIgnored('src/screens/Profile/ConnectionsScreen.jsx:preloadRequests'));
        }

        if (initialFetchTab === 'followers') {
          const hydrated = withState(slice.list || []);
          setFollowers(hydrated);
          setCursors((prev) => ({ ...prev, followers: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, followers: Boolean(slice.hasMore && slice.nextCursor) }));
          if (!slice.rejected) {
            setTabErrors((prev) => ({ ...prev, followers: null }));
            persistWarmPatch({ followers: hydrated, capabilities: mergedCaps }, resolvedUid);
          }
        } else if (initialFetchTab === 'following') {
          const hydrated = withState(slice.list || []);
          setFollowing(hydrated);
          setCursors((prev) => ({ ...prev, following: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, following: Boolean(slice.hasMore && slice.nextCursor) }));
          if (!slice.rejected) {
            setTabErrors((prev) => ({ ...prev, following: null }));
            persistWarmPatch({ following: hydrated, capabilities: mergedCaps }, resolvedUid);
          }
        } else if (initialFetchTab === 'friends') {
          const hydrated = withState(slice.list || []);
          setFriends(hydrated);
          setCursors((prev) => ({ ...prev, friends: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, friends: Boolean(slice.hasMore && slice.nextCursor) }));
          if (!resolvedIsOwner && Array.isArray(slice.viewerMutuals)) {
            setViewerMutuals(slice.viewerMutuals);
            setViewerMutualsTotal(Number(slice.viewerMutualsTotal ?? slice.viewerMutuals.length));
            setViewerMutualsTruncated(Boolean(slice.viewerMutualsTruncated));
          }
          if (!slice.rejected) {
            setTabErrors((prev) => ({ ...prev, friends: null }));
            persistWarmPatch({ friends: hydrated, capabilities: mergedCaps }, resolvedUid);
            if (resolvedIsOwner) syncOwnerFriendCount(hydrated, Boolean(slice.hasMore));
          }
        } else if (initialFetchTab === 'discover') {
          const hydrated = withState(slice.list || []);
          setSuggestions(hydrated);
          if (!slice.rejected) setDiscoverLoaded(true);
          if (Array.isArray(slice.sentReqs)) {
            sentFriendLoadedRef.current = true;
            setSentFriendIds(new Set(slice.sentReqs.map((r) => r.toUserId).filter(Boolean)));
          }
          if (resolvedIsOwner && currentUserId && !slice.rejected) {
            setTabErrors((prev) => ({ ...prev, discover: null }));
            persistWarmPatch({ suggestions: hydrated });
          }
        } else if (initialFetchTab === 'requests') {
          setReceivedFriendRequests(slice.incomingFriendReqs || []);
          setFollowRequests(slice.incomingFollowReqs || []);
          if (resolvedIsOwner && currentUserId && !slice.rejected) {
            setTabErrors((prev) => ({ ...prev, requests: null }));
            persistWarmPatch({
              receivedFriendRequests: slice.incomingFriendReqs || [],
              followRequests: slice.incomingFollowReqs || [],
            });
          }
        }
      } catch (err) {
        __log.error('Failed to load connection graph:', err);
        // Profile or safety-relationship failure must never be interpreted as
        // a public/empty graph and then used to enable social actions.
        if (isMounted) {
          const denied = err?.code === 'permission-denied' || err?.code === 'functions/permission-denied';
          if (routeIsOwner || !denied) {
            if (!hasWarmConns) {
              const rawMsg = String(err?.message || '');
              const lowerMsg = rawMsg.toLowerCase();
              setLoadError(
                lowerMsg.includes('timeout') || lowerMsg.includes('deadline-exceeded')
                  ? 'Network is slow — please try again.'
                  : lowerMsg.includes('index')
                    ? 'Connections are syncing — please retry.'
                    : (rawMsg || 'Unable to load connections. Please try again.')
              );
            }
          } else {
            setPermissionDenied(true);
          }
        }
      } finally {
        if (isMounted) {
          setLoading(false);
          setInitialResolved(true);
        }
      }
    };

    loadData();
    return () => {
      isMounted = false;
    };
  }, [targetUserId, currentUserId, routeIsOwner, refreshNonce, authInitialized, fetchTabSlice, hydrateFollowStates, persistWarmPatch, syncOwnerFriendCount, isCreatorOrAdvanced]);

  // Secondary tabs hydrate immediately from warm cache and lazy-load via Firestore
  // only when the user actually selects a tab below, avoiding a 4-tab query fan-out on mount.

  // Ref snapshot so lazy-load avoids re-running whenever list lengths mutate.
  const listsSnapshotRef = useRef({
    followers: [],
    following: [],
    friends: [],
    suggestions: [],
    receivedFriendRequests: [],
    followRequests: [],
  });
  listsSnapshotRef.current = {
    followers,
    following,
    friends,
    suggestions,
    receivedFriendRequests,
    followRequests,
  };

  // Lazy-load secondary tabs on first selection after profile + capabilities resolve.
  useEffect(() => {
    if (!initialResolved || loading || permissionDenied || loadError || !capabilities || !targetProfile) return;
    if (loadedTabsRef.current.has(activeTab)) return;
    const resolvedUid = targetProfile.id || targetProfile.uid || targetUserId;
    const resolvedIsOwner = Boolean(currentUserId && resolvedUid === currentUserId);
    const tabAllowed = (
      (activeTab === 'followers' && (resolvedIsOwner || Boolean(capabilities.canViewFollowers))) ||
      (activeTab === 'following' && (resolvedIsOwner || Boolean(capabilities.canViewFollowing))) ||
      (activeTab === 'friends' && (resolvedIsOwner || Boolean(capabilities.canViewFriends))) ||
      (activeTab === 'discover' && resolvedIsOwner) ||
      (activeTab === 'requests' && resolvedIsOwner)
    );
    if (!tabAllowed) return;

    const gen = ++lazyLoadGenRef.current;
    const requestedTargetId = targetUserId;
    let active = true;
    const snap = listsSnapshotRef.current;
    const hasWarm = Boolean(
      (activeTab === 'followers' && snap.followers.length > 0) ||
      (activeTab === 'following' && snap.following.length > 0) ||
      (activeTab === 'friends' && snap.friends.length > 0) ||
      (activeTab === 'discover' && snap.suggestions.length > 0) ||
      (activeTab === 'requests' && (snap.receivedFriendRequests.length > 0 || snap.followRequests.length > 0))
    );
    if (!hasWarm) setLoadingTab(activeTab);

    (async () => {
      try {
        const userService = getUserService();
        const slice = await fetchTabSlice({
          tab: activeTab,
          userService,
          resolvedUid,
          resolvedIsOwner,
          caps: capabilities,
          hasWarmConns: hasWarm,
          warmConns: snap,
        });
        if (!active || targetKeyRef.current !== requestedTargetId || lazyLoadGenRef.current !== gen) return;
        if (slice.rejected) {
          if (!hasWarm) {
            setTabErrors((prev) => ({
              ...prev,
              [activeTab]: slice.rejected?.message || `Could not load ${activeTab}.`,
            }));
          }
          return;
        }
        loadedTabsRef.current.add(activeTab);
        setTabErrors((prev) => ({ ...prev, [activeTab]: null }));
        const needsLazyHydration = Array.isArray(slice.list) && slice.list.some(
          (u) => !u?.isMutualFriend && (typeof u?.isFollowing !== 'boolean' || typeof u?.isFollower !== 'boolean')
        );
        const withState = needsLazyHydration
          ? await hydrateFollowStates(userService, [slice.list])
          : (list) => list;
        if (!active || targetKeyRef.current !== requestedTargetId || lazyLoadGenRef.current !== gen) return;

        if (activeTab === 'followers') {
          const hydrated = withState(slice.list || []);
          setFollowers(hydrated);
          setCursors((prev) => ({ ...prev, followers: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, followers: Boolean(slice.hasMore && slice.nextCursor) }));
          persistWarmPatch({ followers: hydrated, capabilities }, resolvedUid);
        } else if (activeTab === 'following') {
          const hydrated = withState(slice.list || []);
          setFollowing(hydrated);
          setCursors((prev) => ({ ...prev, following: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, following: Boolean(slice.hasMore && slice.nextCursor) }));
          persistWarmPatch({ following: hydrated, capabilities }, resolvedUid);
        } else if (activeTab === 'friends') {
          const hydrated = withState(slice.list || []);
          setFriends(hydrated);
          setCursors((prev) => ({ ...prev, friends: slice.nextCursor || null }));
          setHasMore((prev) => ({ ...prev, friends: Boolean(slice.hasMore && slice.nextCursor) }));
          if (!resolvedIsOwner && Array.isArray(slice.viewerMutuals)) {
            setViewerMutuals(slice.viewerMutuals);
            setViewerMutualsTotal(Number(slice.viewerMutualsTotal ?? slice.viewerMutuals.length));
            setViewerMutualsTruncated(Boolean(slice.viewerMutualsTruncated));
          }
          persistWarmPatch({ friends: hydrated, capabilities }, resolvedUid);
          if (resolvedIsOwner && currentUserId) {
            syncOwnerFriendCount(hydrated, Boolean(slice.hasMore));
          }
        } else if (activeTab === 'discover') {
          const hydrated = withState(slice.list || []);
          setSuggestions(hydrated);
          setDiscoverLoaded(true);
          if (Array.isArray(slice.sentReqs)) {
            sentFriendLoadedRef.current = true;
            setSentFriendIds(new Set(slice.sentReqs.map((r) => r.toUserId).filter(Boolean)));
          }
          if (resolvedIsOwner && currentUserId) persistWarmPatch({ suggestions: hydrated });
        } else if (activeTab === 'requests') {
          const friendReqs = slice.incomingFriendReqs || [];
          const followReqs = slice.incomingFollowReqs || [];
          setReceivedFriendRequests(friendReqs);
          setFollowRequests(followReqs);
          if (resolvedIsOwner && currentUserId) {
            persistWarmPatch({ receivedFriendRequests: friendReqs, followRequests: followReqs });
          }
        }
      } finally {
        if (active && lazyLoadGenRef.current === gen) {
          setLoadingTab((prev) => (prev === activeTab ? null : prev));
        }
      }
    })();

    return () => { active = false; };
  }, [
    initialResolved,
    activeTab,
    loading,
    permissionDenied,
    loadError,
    capabilities,
    targetProfile,
    targetUserId,
    currentUserId,
    fetchTabSlice,
    hydrateFollowStates,
    persistWarmPatch,
    syncOwnerFriendCount,
  ]);

  const loadMoreSeqRef = useRef(0);

  // Cursor-based Load More for active list tab
  const handleLoadMore = useCallback(async () => {
    if (loadingMoreTab || activeTab === 'discover') return;
    const requestedTab = activeTab;
    const cursor = cursors[requestedTab];
    if (!cursor || !hasMore[requestedTab] || !targetUserId) return;

    const seq = ++loadMoreSeqRef.current;
    const requestedTargetId = targetUserId;
    const requestedViewerId = currentUserId;
    const resolvedUid = targetProfile?.id || targetProfile?.uid || targetUserId;
    const extraTargetOpt = resolvedUid !== targetUserId ? { targetUid: resolvedUid } : {};
    setLoadingMoreTab(requestedTab);
    try {
      const userService = getUserService();

      let res = null;
      let rawNext = [];
      if (requestedTab === 'followers') {
        res = await userService.getFollowers(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, startAfter: cursor, ...extraTargetOpt });
        rawNext = res?.followers || [];
      } else if (requestedTab === 'following') {
        res = await userService.getFollowing(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, startAfter: cursor, ...extraTargetOpt });
        rawNext = res?.following || res?.friends || [];
      } else if (requestedTab === 'friends') {
        res = await userService.getFriends(targetUserId, { viewerId: currentUserId, limit: PAGE_SIZE, startAfter: cursor, ...extraTargetOpt });
        rawNext = res?.mutualFriends || res?.friends || [];
      }

      const withState = await hydrateFollowStates(userService, [rawNext]);
      if (
        targetKeyRef.current !== requestedTargetId ||
        seq !== loadMoreSeqRef.current ||
        viewerUidRef.current !== requestedViewerId
      ) return;
      const hydrated = withState(rawNext);

      const mergeUnique = (prev) => {
        const seen = new Set(prev.map((u) => u?.id || u?.uid));
        return [...prev, ...hydrated.filter((u) => !seen.has(u?.id || u?.uid))];
      };

      if (requestedTab === 'followers') {
        setFollowers((prev) => {
          const merged = mergeUnique(prev);
          persistWarmPatch({ followers: merged, capabilities }, resolvedUid);
          return merged;
        });
      } else if (requestedTab === 'following') {
        setFollowing((prev) => {
          const merged = mergeUnique(prev);
          persistWarmPatch({ following: merged, capabilities }, resolvedUid);
          return merged;
        });
      } else if (requestedTab === 'friends') {
        setFriends((prev) => {
          const merged = mergeUnique(prev);
          persistWarmPatch({ friends: merged, capabilities }, resolvedUid);
          return merged;
        });
      }

      setCursors((prev) => ({ ...prev, [requestedTab]: res?.nextCursor || null }));
      setHasMore((prev) => ({ ...prev, [requestedTab]: Boolean(res?.hasMore && res?.nextCursor) }));
    } catch (err) {
      if (seq === loadMoreSeqRef.current) {
        toast.error(err?.message || 'Could not load more connections');
      }
    } finally {
      if (seq === loadMoreSeqRef.current) {
        setLoadingMoreTab(null);
      }
    }
  }, [loadingMoreTab, activeTab, cursors, hasMore, targetUserId, targetProfile, currentUserId, hydrateFollowStates, persistWarmPatch, capabilities]);

  // Tracks timestamps of self-originated optimistic graph mutations so the
  // window-wide `arvdoul:connections_mutated` broadcast doesn't immediately force
  // a redundant full list reload while our local rows & warm cache are already
  // up to date.
  const lastSelfMutationAtRef = useRef(0);

  // Handle follow toggle with optimistic update, per-row busy lock, & full state rollback across all lists
  const handleFollowToggle = useCallback(async (targetId, currentFollowState) => {
    if (!currentUserId || !targetId) return;
    if (followBusyIds.has(targetId)) return;
    lastSelfMutationAtRef.current = Date.now();
    const nextState = !currentFollowState;

    setFollowBusyIds((prev) => new Set(prev).add(targetId));

    const snap = listsRef.current;
    const existingRow = [...snap.followers, ...snap.following, ...snap.friends, ...snap.suggestions].find(
      (u) => (u.id || u.uid) === targetId
    );
    const prevSnapshot = {
      isFollowing: existingRow?.isFollowing ?? currentFollowState,
      isMutualFriend: existingRow?.isMutualFriend ?? false,
      requestStatus: existingRow?.requestStatus ?? null,
    };

    const knownFollower = Boolean(
      existingRow?.isFollower ||
      (isOwner && snap.followers.some((f) => (f.id || f.uid) === targetId))
    );
    const expectsRequest = Boolean(nextState && existingRow?.isPrivate === true);
    const optimisticMutual = Boolean(nextState && !expectsRequest && knownFollower);
    const updater = (list) =>
      list.map((u) => (u.id === targetId || u.uid === targetId
        ? (expectsRequest
            ? { ...u, isFollowing: false, isMutualFriend: false, requestStatus: 'pending' }
            : { ...u, isFollowing: nextState, isMutualFriend: Boolean(nextState && (u.isFollower || knownFollower)), requestStatus: null })
        : u));
    setFollowers(updater);
    setFollowing(updater);
    setFriends(updater);
    setSuggestions(updater);

    const rollback = () => {
      const rollbacker = (list) =>
        list.map((u) => (u.id === targetId || u.uid === targetId
          ? {
              ...u,
              isFollowing: prevSnapshot.isFollowing,
              isMutualFriend: prevSnapshot.isMutualFriend,
              requestStatus: prevSnapshot.requestStatus,
            }
          : u));
      setFollowers(rollbacker);
      setFollowing(rollbacker);
      setFriends(rollbacker);
      setSuggestions(rollbacker);
    };

    try {
      if (nextState) {
        const result = await follow(currentUserId, targetId);
        if (result?.success === false) {
          rollback();
          return;
        }
        const latest = listsRef.current;
        if (result?.requested || result?.requestStatus === 'pending') {
          const markRequested = (list) =>
            list.map((u) => (u.id === targetId || u.uid === targetId
              ? { ...u, isFollowing: false, isMutualFriend: false, requestStatus: 'pending' }
              : u));
          const nextFollowers = markRequested(latest.followers);
          const nextFollowing = markRequested(latest.following);
          const nextFriends = markRequested(latest.friends);
          const nextSuggestions = markRequested(latest.suggestions);
          setFollowers(markRequested);
          setFollowing(markRequested);
          setFriends(markRequested);
          setSuggestions(markRequested);
          if (isOwner) {
            persistWarmPatch({
              followers: nextFollowers,
              following: nextFollowing,
              friends: nextFriends,
              suggestions: nextSuggestions,
              receivedFriendRequests: latest.receivedFriendRequests,
              followRequests: latest.followRequests,
            }, currentUserId);
          }
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: { actorUserId: currentUserId, targetUserId: targetId, followState: 'requested', isFollower: knownFollower },
          }));
          return;
        }
        const applyFollowing = (prev) => {
          const exists = prev.some((u) => (u.id || u.uid) === targetId);
          if (!existingRow) return updater(prev);
          const nextRow = { ...existingRow, isFollowing: true, isMutualFriend: optimisticMutual, requestStatus: null };
          return exists ? prev.map((u) => ((u.id || u.uid) === targetId ? nextRow : u)) : [nextRow, ...prev];
        };
        const applyMutualFriend = (prev) => {
          if (!optimisticMutual || !existingRow) return updater(prev);
          const exists = prev.some((u) => (u.id || u.uid) === targetId);
          const nextRow = { ...existingRow, isFollowing: true, isMutualFriend: true, requestStatus: null };
          return exists ? prev.map((u) => ((u.id || u.uid) === targetId ? nextRow : u)) : [nextRow, ...prev];
        };
        if (isOwner) {
          setFollowing(applyFollowing);
          if (optimisticMutual) setFriends(applyMutualFriend);
          const nextFollowers = updater(latest.followers);
          const nextFollowing = applyFollowing(latest.following);
          const nextFriends = optimisticMutual ? applyMutualFriend(latest.friends) : updater(latest.friends);
          const nextSuggestions = updater(latest.suggestions);
          persistWarmPatch({
            followers: nextFollowers,
            following: nextFollowing,
            friends: nextFriends,
            suggestions: nextSuggestions,
            receivedFriendRequests: latest.receivedFriendRequests,
            followRequests: latest.followRequests,
          }, currentUserId);
          if (!result?.alreadyFollowing) {
            applyOwnerCountDeltas({ followingDelta: 1, friendDelta: optimisticMutual ? 1 : 0 });
          }
        } else if (optimisticMutual) {
          setFriends(applyMutualFriend);
        }
        window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
          detail: { actorUserId: currentUserId, targetUserId: targetId, followState: 'following', isFollower: knownFollower },
        }));
      } else {
        const result = await unfollow(currentUserId, targetId);
        if (result?.success === false) {
          rollback();
          return;
        }
        const latest = listsRef.current;
        if (isOwner) {
          const filterOutTarget = (list) => list.filter((u) => (u.id || u.uid) !== targetId);
          setFollowing(filterOutTarget);
          setFriends(filterOutTarget);
          const nextFollowers = updater(latest.followers);
          const nextFollowing = filterOutTarget(latest.following);
          const nextFriends = filterOutTarget(latest.friends);
          const nextSuggestions = updater(latest.suggestions);
          persistWarmPatch({
            followers: nextFollowers,
            following: nextFollowing,
            friends: nextFriends,
            suggestions: nextSuggestions,
            receivedFriendRequests: latest.receivedFriendRequests,
            followRequests: latest.followRequests,
          }, currentUserId);
          if (!result?.alreadyNotFollowing) {
            applyOwnerCountDeltas({ followingDelta: -1, friendDelta: prevSnapshot.isMutualFriend ? -1 : 0 });
          }
        }
        window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
          detail: {
            actorUserId: currentUserId,
            targetUserId: targetId,
            followState: knownFollower ? 'follow_back' : 'none',
            isFollower: knownFollower,
          },
        }));
      }
    } catch (err) {
      rollback();
      __log.warn('Connection follow toggle failed:', err?.message || err);
      toast.error(err?.message || (nextState ? 'Could not follow this account' : 'Could not unfollow this account'));
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  }, [currentUserId, isOwner, follow, unfollow, followBusyIds, persistWarmPatch, applyOwnerCountDeltas]);

  // Withdraw a pending follow request (private target).
  const handleCancelRequest = useCallback(async (targetId) => {
    if (!currentUserId || !targetId || followBusyIds.has(targetId)) return;
    lastSelfMutationAtRef.current = Date.now();
    setFollowBusyIds((prev) => new Set(prev).add(targetId));
    const clearRequested = (list) =>
      list.map((u) => (u.id === targetId || u.uid === targetId
        ? { ...u, isFollowing: false, isMutualFriend: false, requestStatus: null }
        : u));
    try {
      const result = await cancelFollowRequest(currentUserId, targetId);
      if (result?.success === false) {
        toast.error(result?.error || 'Could not withdraw the follow request');
        return;
      }
      setFollowers(clearRequested);
      setFollowing(clearRequested);
      setFriends(clearRequested);
      setSuggestions(clearRequested);
      if (isOwner) {
        patchWarmConnectionsFollow(currentUserId, targetId, {
          isFollowing: false,
          isMutualFriend: false,
          requestStatus: null,
        });
      }
      const snap = listsRef.current;
      const knownFollower = Boolean(
        (isOwner && snap.followers.some((f) => (f.id || f.uid) === targetId)) ||
        [...snap.followers, ...snap.following, ...snap.friends, ...snap.suggestions].find((u) => (u.id || u.uid) === targetId)?.isFollower
      );
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: {
          actorUserId: currentUserId,
          targetUserId: targetId,
          followState: knownFollower ? 'follow_back' : 'none',
          isFollower: knownFollower,
        },
      }));
    } catch (err) {
      __log.warn('Follow request withdrawal failed:', err?.message || err);
      toast.error(err?.message || 'Could not withdraw the follow request');
    } finally {
      setFollowBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  }, [currentUserId, isOwner, cancelFollowRequest, followBusyIds]);

  // Send or cancel friend request from owner Discover tab
  const handleFriendRequestToggle = useCallback(async (targetId) => {
    if (!currentUserId || !targetId || friendBusyIds.has(targetId)) return;
    lastSelfMutationAtRef.current = Date.now();
    const isSent = sentFriendIds.has(targetId);

    setFriendBusyIds((prev) => new Set(prev).add(targetId));
    try {
      const svc = getUserService();
      if (isSent) {
        await svc.cancelFriendRequest(currentUserId, targetId);
        setSentFriendIds((prev) => {
          const next = new Set(prev);
          next.delete(targetId);
          return next;
        });
        toast.info('Friend request withdrawn');
      } else {
        const res = await svc.sendFriendRequest(currentUserId, targetId);
        if (res?.alreadyFriends) {
          toast.info('You are already mutual friends');
        } else {
          setSentFriendIds((prev) => new Set(prev).add(targetId));
          toast.success('Friend request sent');
        }
      }
    } catch (err) {
      toast.error(err?.message || 'Could not update friend request');
    } finally {
      setFriendBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  }, [currentUserId, friendBusyIds, sentFriendIds]);

  const handleRemoveFriend = useCallback(async (targetId) => {
    if (!currentUserId || !targetId || friendBusyIds.has(targetId)) return;
    const row = listsRef.current.friends.find((u) => (u.id || u.uid) === targetId) || null;
    const rowName = resolveActorName([row?.displayName, row?.username], targetId);
    const ok = await confirm({
      title: 'Remove friend?',
      description: `This removes your mutual friendship with ${rowName}. You can send a new friend request later.`,
      confirmText: 'Remove friend',
      tone: 'danger',
    });
    if (!ok) return;
    lastSelfMutationAtRef.current = Date.now();
    setFriendBusyIds((prev) => new Set(prev).add(targetId));
    try {
      const svc = getUserService();
      const result = await svc.removeFriend(currentUserId, targetId);
      const filterOut = (list) => list.filter((u) => (u.id || u.uid) !== targetId);
      const latest = listsRef.current;
      const nextFollowers = filterOut(latest.followers);
      const nextFollowing = filterOut(latest.following);
      const nextFriends = filterOut(latest.friends);
      setFollowers(nextFollowers);
      setFollowing(nextFollowing);
      setFriends(nextFriends);
      persistWarmPatch({
        followers: nextFollowers,
        following: nextFollowing,
        friends: nextFriends,
        suggestions: latest.suggestions,
        receivedFriendRequests: latest.receivedFriendRequests,
        followRequests: latest.followRequests,
      }, currentUserId);
      applyOwnerCountDeltas({
        followerDelta: -(Number(result?.removedReverse) || 0),
        followingDelta: -(Number(result?.removedForward) || 0),
        friendDelta: (Number(result?.removedForward) || Number(result?.removedReverse)) ? -1 : 0,
      });
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { targetUid: targetId, action: 'removed' },
      }));
      toast.success(`Removed ${rowName} from friends`);
    } catch (err) {
      toast.error(err?.message || 'Could not remove this friend');
    } finally {
      setFriendBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  }, [currentUserId, friendBusyIds, confirm, persistWarmPatch, applyOwnerCountDeltas]);

  const handleRespondFriendRequest = useCallback(async (requestId, accept) => {
    if (!currentUserId || !requestId || requestBusyIds.has(requestId)) return;
    lastSelfMutationAtRef.current = Date.now();
    const req = receivedFriendRequests.find((r) => r.id === requestId) || null;
    setRequestBusyIds((prev) => new Set(prev).add(requestId));
    try {
      const svc = getUserService();
      let res = null;
      if (accept) {
        res = await svc.acceptFriendRequest(requestId, currentUserId);
        if (res?.blocked) toast.info('Blocked user request closed');
        else toast.success('Friend request accepted');
      } else {
        await svc.declineFriendRequest(requestId, currentUserId);
        toast.info('Friend request declined');
      }
      const nextReqs = receivedFriendRequests.filter((r) => r.id !== requestId);
      setReceivedFriendRequests(nextReqs);

      const peerId = req?.fromUserId || req?.peerProfile?.uid || req?.peerProfile?.id || null;
      if (accept && res?.success !== false && !res?.blocked && peerId) {
        const peerBase = req?.peerProfile || {
          id: peerId,
          uid: peerId,
          displayName: req?.fromUserDisplayName || null,
          username: req?.fromUserUsername || '',
          photoURL: req?.fromUserPhotoURL || null,
          level: req?.fromUserLevel ?? null,
        };
        const mutualRow = { ...peerBase, id: peerId, uid: peerId, isFollowing: true, isFollower: true, isMutualFriend: true, requestStatus: null };
        const upsertRow = (list) => {
          const exists = list.some((u) => (u.id || u.uid) === peerId);
          return exists
            ? list.map((u) => ((u.id || u.uid) === peerId ? { ...u, ...mutualRow } : u))
            : [mutualRow, ...list];
        };
        const alreadyFollower = followers.some((u) => (u.id || u.uid) === peerId);
        const alreadyFollowing = following.some((u) => (u.id || u.uid) === peerId);
        const alreadyFriend = friends.some((u) => (u.id || u.uid) === peerId);
        const nextFollowers = upsertRow(followers);
        const nextFollowing = upsertRow(following);
        const nextFriends = upsertRow(friends);
        setFollowers(nextFollowers);
        setFollowing(nextFollowing);
        setFriends(nextFriends);
        setSuggestions(upsertRow(suggestions));
        persistWarmPatch({
          followers: nextFollowers,
          following: nextFollowing,
          friends: nextFriends,
          receivedFriendRequests: nextReqs,
        }, currentUserId);
        applyOwnerCountDeltas({
          followerDelta: Number.isFinite(res?.deltaForward) ? res.deltaForward : (!alreadyFollower ? 1 : 0),
          followingDelta: Number.isFinite(res?.deltaReverse) ? res.deltaReverse : (!alreadyFollowing ? 1 : 0),
          friendDelta: alreadyFriend ? 0 : 1,
        });
      } else {
        persistWarmPatch({ receivedFriendRequests: nextReqs }, currentUserId);
      }
      lastSelfMutationAtRef.current = Date.now();
    } catch (err) {
      toast.error(err?.message || 'Could not update friend request');
    } finally {
      setRequestBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(requestId);
        return next;
      });
    }
  }, [currentUserId, requestBusyIds, receivedFriendRequests, followers, following, friends, suggestions, persistWarmPatch, applyOwnerCountDeltas]);

  const handleRespondFollowRequest = useCallback(async (requestId, approve) => {
    if (!currentUserId || !requestId || requestBusyIds.has(requestId)) return;
    lastSelfMutationAtRef.current = Date.now();
    const req = followRequests.find((r) => r.id === requestId) || null;
    setRequestBusyIds((prev) => new Set(prev).add(requestId));
    try {
      const svc = getUserService();
      let res = null;
      if (approve) {
        res = await svc.approveFollowRequest(requestId, currentUserId);
        if (res?.blocked) toast.info('Blocked user request closed');
        else toast.success('Follow request approved');
      } else {
        await svc.declineFollowRequest(requestId, currentUserId);
        toast.info('Follow request declined');
      }
      const nextFollowReqs = followRequests.filter((r) => r.id !== requestId);
      setFollowRequests(nextFollowReqs);

      const peerId = req?.fromUserId || req?.peerProfile?.uid || req?.peerProfile?.id || null;
      if (approve && res?.success !== false && !res?.blocked && peerId) {
        const isAlsoFollowing = following.some((u) => (u.id || u.uid) === peerId);
        const alreadyFollower = followers.some((u) => (u.id || u.uid) === peerId);
        const alreadyFriend = friends.some((u) => (u.id || u.uid) === peerId);
        const peerBase = req?.peerProfile || {
          id: peerId,
          uid: peerId,
          displayName: req?.fromUserDisplayName || null,
          username: req?.fromUserUsername || '',
          photoURL: req?.fromUserPhotoURL || null,
          level: req?.fromUserLevel ?? null,
        };
        const followerRow = {
          ...peerBase,
          id: peerId,
          uid: peerId,
          isFollower: true,
          isFollowing: isAlsoFollowing,
          isMutualFriend: isAlsoFollowing,
        };
        const nextFollowers = alreadyFollower
          ? followers.map((u) => ((u.id || u.uid) === peerId ? { ...u, ...followerRow } : u))
          : [followerRow, ...followers];
        const nextFollowing = following.map((u) => ((u.id || u.uid) === peerId ? { ...u, isFollower: true, isMutualFriend: true } : u));
        const nextFriends = isAlsoFollowing && !alreadyFriend
          ? [followerRow, ...friends]
          : friends;
        setFollowers(nextFollowers);
        setFollowing(nextFollowing);
        setFriends(nextFriends);
        persistWarmPatch({
          followers: nextFollowers,
          following: nextFollowing,
          friends: nextFriends,
          followRequests: nextFollowReqs,
        }, currentUserId);
        applyOwnerCountDeltas({
          followerDelta: alreadyFollower ? 0 : 1,
          friendDelta: isAlsoFollowing && !alreadyFriend ? 1 : 0,
        });
      } else {
        persistWarmPatch({ followRequests: nextFollowReqs }, currentUserId);
      }
      lastSelfMutationAtRef.current = Date.now();
    } catch (err) {
      toast.error(err?.message || 'Could not update follow request');
    } finally {
      setRequestBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(requestId);
        return next;
      });
    }
  }, [currentUserId, requestBusyIds, followRequests, followers, following, friends, persistWarmPatch, applyOwnerCountDeltas]);

  const followersUnlocked = Boolean(isOwner || isCreatorOrAdvanced || effectiveLevel === null);

  const tabVisible = useMemo(() => ({
    followers: followersUnlocked && (isOwner || Boolean(capabilities?.canViewFollowers)),
    following: followersUnlocked && (isOwner || Boolean(capabilities?.canViewFollowing)),
    friends: isOwner || Boolean(capabilities?.canViewFriends),
    requests: isOwner,
    discover: isOwner,
  }), [followersUnlocked, isOwner, capabilities]);

  useEffect(() => {
    if (loading || !capabilities) return;
    if (!tabVisible[activeTab]) {
      const fallback = ['followers', 'following', 'friends', 'requests', 'discover'].find((k) => tabVisible[k]);
      if (fallback) setActiveTab(fallback);
    }
  }, [loading, capabilities, tabVisible, activeTab]);

  const combinedRequestsCount = receivedFriendRequests.length + followRequests.length;

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const normalizedRequestItems = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    const filterBySearch = (item) => {
      if (!q) return true;
      const peer = item.peerProfile || {};
      const name = String(item.fromUserDisplayName || peer.displayName || '').toLowerCase();
      const user = String(item.fromUserUsername || peer.username || '').toLowerCase();
      return name.includes(q) || user.includes(q);
    };
    return {
      friend: receivedFriendRequests.filter(filterBySearch),
      follow: followRequests.filter(filterBySearch),
    };
  }, [receivedFriendRequests, followRequests, deferredSearchQuery]);

  const currentItems = useMemo(() => {
    if (activeTab === 'requests' && tabVisible.requests) {
      return [...normalizedRequestItems.friend, ...normalizedRequestItems.follow];
    }
    let rawList = [];
    if (activeTab === 'followers' && tabVisible.followers) rawList = followers;
    else if (activeTab === 'following' && tabVisible.following) rawList = following;
    else if (activeTab === 'friends' && tabVisible.friends) rawList = friends;
    else if (activeTab === 'discover' && tabVisible.discover) rawList = suggestions;

    if (!deferredSearchQuery.trim()) return rawList;
    const q = deferredSearchQuery.toLowerCase().trim();
    return rawList.filter((item) => {
      const name = (item.displayName || '').toLowerCase();
      const user = (item.username || '').toLowerCase();
      const bio = (item.bio || '').toLowerCase();
      return name.includes(q) || user.includes(q) || bio.includes(q);
    });
  }, [activeTab, tabVisible, followers, following, friends, suggestions, normalizedRequestItems, deferredSearchQuery]);

  const tabs = useMemo(() => {
    // Tab badges are totals, not page sizes. The loaded arrays hold at most one
    // page (PAGE_SIZE), so `followers.length` told a 1,200-follower account it had
    // 30. Prefer the profile's aggregate; fall back to the loaded page with a
    // "+" while more pages exist.
    const tabCount = (tab, authoritative, loaded) => {
      if (authoritative !== null && authoritative !== undefined && authoritative !== '') {
        const total = Number(authoritative);
        if (Number.isFinite(total) && total >= 0) return total;
      }
      if (loaded > 0 || loadedTabsRef.current.has(tab)) {
        return hasMore[tab] ? `${loaded}+` : loaded;
      }
      return null;
    };

    return [
      tabVisible.followers && { id: 'followers', label: 'Followers', count: tabCount('followers', targetProfile?.followerCount, followers.length), icon: Users },
      tabVisible.following && { id: 'following', label: 'Following', count: tabCount('following', targetProfile?.followingCount, following.length), icon: UserCheck },
      tabVisible.friends && {
        id: 'friends',
        label: isOwner ? 'Friends' : 'Mutual',
        // A visitor sees the mutual list, never the target's total friend count.
        count: tabCount(
          'friends',
          isOwner
            ? (targetProfile?.friendCount ?? storeFriendCount ?? (friends.length > 0 || loadedTabsRef.current.has('friends') ? friends.length : null))
            : (friends.length > 0 || loadedTabsRef.current.has('friends') ? friends.length : null),
          friends.length
        ),
        icon: ShieldCheck,
      },
      tabVisible.requests && { id: 'requests', label: 'Requests', count: combinedRequestsCount, icon: Inbox },
      tabVisible.discover && { id: 'discover', label: 'Discover', count: (discoverLoaded || suggestions.length > 0) ? suggestions.length : null, icon: UserPlus },
    ].filter(Boolean);
  }, [tabVisible, targetProfile?.followerCount, targetProfile?.followingCount, targetProfile?.friendCount, storeFriendCount, followers.length, following.length, friends.length, hasMore, combinedRequestsCount, suggestions.length, discoverLoaded, isOwner]);

  useEffect(() => {
    vibeRingCheckedRef.current = new Set();
    setVibeRingMap(new Map());
  }, [currentUserId, refreshNonce]);

  useEffect(() => {
    if (!currentUserId) return;
    const candidateIds = new Set();
    viewerMutuals.slice(0, 12).forEach((m) => {
      const id = m?.id || m?.uid;
      if (id) candidateIds.add(id);
    });
    if (activeTab === 'requests') {
      normalizedRequestItems.friend.slice(0, 30).forEach((r) => {
        if (r?.fromUserId) candidateIds.add(r.fromUserId);
      });
      normalizedRequestItems.follow.slice(0, 30).forEach((r) => {
        if (r?.fromUserId) candidateIds.add(r.fromUserId);
      });
    } else {
      currentItems.slice(0, 45).forEach((u) => {
        const id = u?.id || u?.uid;
        if (id) candidateIds.add(id);
      });
    }
    const pendingIds = Array.from(candidateIds).filter((id) => !vibeRingCheckedRef.current.has(id));
    if (pendingIds.length === 0) return;

    let cancelled = false;
    pendingIds.forEach((id) => vibeRingCheckedRef.current.add(id));
    getStoryService()
      .getUserVibeRingStates(pendingIds, currentUserId)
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
    currentUserId,
    activeTab,
    viewerMutuals,
    currentItems,
    normalizedRequestItems,
    refreshNonce,
  ]);

  const targetDisplayName = targetProfile
    ? resolveActorName([targetProfile.displayName, targetProfile.username], targetUserId)
    : null;

  const activeTabLabel = useMemo(() => {
    if (activeTab === 'followers') return 'Followers';
    if (activeTab === 'following') return 'Following';
    if (activeTab === 'requests') return 'Requests';
    if (activeTab === 'discover') return 'Discover';
    return isOwner ? 'Friends' : 'Mutual Friends';
  }, [activeTab, isOwner]);

  // Coordinate title, subtitle, search, and refresh with TopAppBar (without avatar)
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('arvdoul:network_header_state', {
      detail: {
        title: isOwner ? 'Citizen Network' : (targetDisplayName || 'Citizen Network'),
        subtitle: loading
          ? `${activeTabLabel} · Syncing…`
          : `${activeTabLabel} · ${currentItems.length}`,
      },
    }));
  }, [isOwner, targetDisplayName, activeTabLabel, currentItems.length, loading]);

  useEffect(() => {
    const onSearchQuery = (e) => {
      setSearchQuery(typeof e?.detail === 'string' ? e.detail : '');
    };
    const onRefresh = () => {
      setRefreshNonce((n) => n + 1);
    };
    const onConnectionsMutated = () => {
      if (Date.now() - lastSelfMutationAtRef.current < 1500) return;
      setRefreshNonce((n) => n + 1);
    };
    const onRequestChanged = () => {
      if (Date.now() - lastSelfMutationAtRef.current < 1500) return;
      setRefreshNonce((n) => n + 1);
    };
    const onAuthorHidden = (e) => {
      const detail = e?.detail || {};
      const targetId = detail.targetId;
      if (!targetId) return;
      if (detail.action === 'block' || detail.action === 'mute') {
        const dropUser = (list) => list.filter((u) => (u.id || u.uid) !== targetId);
        const dropReq = (list) => list.filter((r) => r.fromUserId !== targetId && r.toUserId !== targetId);
        setFollowers(dropUser);
        setFollowing(dropUser);
        setFriends(dropUser);
        setSuggestions(dropUser);
        setViewerMutuals(dropUser);
        setReceivedFriendRequests(dropReq);
        setFollowRequests(dropReq);
      } else if (detail.action === 'unblock' || detail.action === 'unmute') {
        setRefreshNonce((n) => n + 1);
      }
    };
    const onFollowChanged = (e) => {
      if (Date.now() - lastSelfMutationAtRef.current < 1200) return;
      const detail = e?.detail;
      if (!detail?.targetUserId || !detail?.followState) return;
      const tid = detail.targetUserId;
      const isFollowing = detail.followState === 'following';
      const requestStatus = detail.followState === 'requested' ? 'pending' : null;
      const patch = (list) => list.map((u) => ((u.id || u.uid) === tid
        ? { ...u, isFollowing, isMutualFriend: isFollowing && Boolean(u.isFollower), requestStatus }
        : u));
      setFollowers(patch);
      setFollowing(patch);
      setFriends(patch);
      setSuggestions(patch);
    };
    window.addEventListener('arvdoul:network_search_query', onSearchQuery);
    window.addEventListener('arvdoul:network_refresh', onRefresh);
    window.addEventListener('arvdoul:friend-request-changed', onRequestChanged);
    window.addEventListener('arvdoul:follow-request-changed', onRequestChanged);
    window.addEventListener('arvdoul:author_hidden', onAuthorHidden);
    window.addEventListener('arvdoul:follow-changed', onFollowChanged);
    // userService._invalidateUserCache broadcasts this after any graph mutation
    // (follow/unfollow/block/mute/restrict/accept). Without a listener an open
    // connections list kept the stale count/row after an action taken on the
    // profile or a row menu. Self-originated mutations already patch rows,
    // counts, and warm cache inline, so short-circuit immediate self echoes.
    window.addEventListener('arvdoul:connections_mutated', onConnectionsMutated);
    return () => {
      window.removeEventListener('arvdoul:network_search_query', onSearchQuery);
      window.removeEventListener('arvdoul:network_refresh', onRefresh);
      window.removeEventListener('arvdoul:friend-request-changed', onRequestChanged);
      window.removeEventListener('arvdoul:follow-request-changed', onRequestChanged);
      window.removeEventListener('arvdoul:author_hidden', onAuthorHidden);
      window.removeEventListener('arvdoul:follow-changed', onFollowChanged);
      window.removeEventListener('arvdoul:connections_mutated', onConnectionsMutated);
      window.dispatchEvent(new CustomEvent('arvdoul:network_header_state', { detail: null }));
    };
  }, []);

  return (
    <div className={cn(
      "min-h-[100dvh] pb-24 transition-colors duration-200",
      isDark
        ? "arv-page text-onmedia selection:bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)]"
        : "arv-page text-arv-ink selection:bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)]"
    )}>
      <div className="max-w-3xl mx-auto px-4 pt-2 sm:pt-4 space-y-4">
        {/* Segmented iOS Tab Switcher */}
        <div
          role="tablist"
          aria-label="Connection lists"
          className={cn(
            "p-1 rounded-2xl border flex items-center gap-1 overflow-x-auto no-scrollbar",
            isDark ? cn("border-white/[0.08]", blurEnabled ? "bg-white/[0.025] backdrop-blur" : "bg-arv-surface-raised") : "bg-[color-mix(in_srgb,var(--arv-surface-secondary)_60%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]"
          )}
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.id);
                  setSearchQuery('');
                }}
                className={cn(
                  "relative flex-1 min-w-[92px] min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-all cursor-pointer",
                  active
                    ? isDark
                      ? "bg-white/[0.09] text-onmedia shadow-sm border border-white/[0.14]"
                      : "bg-white text-arv-ink shadow-sm border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)]"
                    : isDark
                      ? "text-arv-ink-muted hover:text-arv-ink-muted"
                      : "text-arv-ink-secondary hover:text-arv-ink"
                )}
              >
                <Icon
                  className={cn(
                    "w-4 h-4 shrink-0",
                    active && (tab.id === 'friends' ? "text-[var(--arv-warning)]" : "text-arvdoul-purple")
                  )}
                  aria-hidden="true"
                />
                <span>{tab.label}</span>
                {tab.count !== null && tab.count !== undefined && (
                  <span className={cn(
                    "px-1.5 py-0.5 rounded-md text-[11px] font-bold tabular-nums",
                    active
                      ? isDark ? "bg-white/10 text-arv-ink-muted" : "bg-arv-surface-inset text-arv-ink"
                      : isDark ? "text-arv-ink-secondary" : "text-arv-ink-secondary"
                  )}>
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Quiet Tier / Access Context Strip */}
        <div className={cn(
          "px-4 py-3 rounded-2xl border flex items-center justify-between gap-3 text-xs",
          isDark
            ? cn("border-white/[0.08] text-arv-ink-muted", blurEnabled ? "bg-white/[0.025] backdrop-blur" : "bg-arv-surface-raised")
            : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] text-arv-ink shadow-[0_1px_6px_rgba(15,23,42,0.03)]"
        )}>
          <div className="min-w-0">
            <span className={cn("font-semibold", isDark ? "text-onmedia" : "text-arv-ink")}>
              {targetDisplayName ? `${targetDisplayName} · ` : ''}
              {effectiveLevel != null ? `Level ${effectiveLevel}` : 'Connection Graph'}
            </span>
            <span className={cn("ml-1.5", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
              {isCreatorOrAdvanced
                ? 'Public broadcast reach, Followers, and Mutual Friends are active.'
                : `Mutual Friends are always available; Level ${LEVEL_GATES.publicFollowers}+ unlocks Public Followers.`}
            </span>
          </div>

          {!isCreatorOrAdvanced && (
            <button
              type="button"
              onClick={() => navigate('/perks')}
              className={cn(
                "min-h-[44px] px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer hover:underline rounded-lg",
                isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]"
              )}
            >
              View Perks
            </button>
          )}
        </div>

        {/* Search Input (shown inline only when TopAppBar is absent; otherwise TopAppBar owns search) */}
        {!hasTopAppBar ? (
          <div className={cn(
            "flex items-center gap-2.5 px-3.5 min-h-[44px] rounded-2xl border transition-colors",
            isDark
              ? cn("border-white/[0.08] focus-within:border-arvdoul-purple/60", blurEnabled ? "bg-white/[0.025] backdrop-blur" : "bg-arv-surface-raised")
              : "bg-white border-arv-line focus-within:border-[var(--arv-brand-violet)]"
          )}>
            <Search className="w-4 h-4 text-arv-ink-muted shrink-0" aria-hidden="true" />
            <input
              aria-label="Search connections"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${
                activeTab === 'followers'
                  ? 'followers'
                  : activeTab === 'following'
                    ? 'following'
                    : activeTab === 'requests'
                      ? 'pending requests'
                      : activeTab === 'discover'
                        ? 'suggested people'
                        : 'mutual friends'
              } by name or handle...`}
              className="flex-1 bg-transparent text-xs sm:text-sm placeholder:text-arv-ink-muted focus:outline-none py-2.5"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-xl flex items-center justify-center hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10 text-arv-ink-secondary dark:text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ) : searchQuery.trim() ? (
          <div className={cn(
            "px-3.5 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs",
            isDark ? cn("border-white/[0.08] text-arv-ink-muted", blurEnabled ? "bg-white/[0.025] backdrop-blur" : "bg-arv-surface-raised") : "bg-white border-arv-line text-arv-ink"
          )}>
            <div className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-arvdoul-purple shrink-0" aria-hidden="true" />
              <span className="truncate">
                Showing matches for <span className="font-semibold">&ldquo;{searchQuery.trim()}&rdquo;</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear connection filter"
              className="min-w-[44px] min-h-[44px] -mr-1.5 flex items-center justify-center rounded-xl hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10 text-arv-ink-muted hover:text-arv-ink dark:hover:text-onmedia cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : null}

        {/* Shared Mutual Connections with Viewer (Public Friends Tab) */}
        {!loading && loadingTab !== activeTab && !permissionDenied && !loadError && !isOwner && activeTab === 'friends' && !searchQuery.trim() && viewerMutuals.length > 0 && (
          <div className={cn(
            "p-3.5 rounded-2xl border space-y-2.5",
            isDark ? cn("border-white/[0.08]", blurEnabled ? "bg-white/[0.025] backdrop-blur" : "bg-arv-surface-raised") : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] shadow-sm"
          )}>
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className={cn("text-xs font-bold uppercase tracking-wider", isDark ? "text-arv-ink-muted" : "text-arv-ink")}>
                Shared with You · {viewerMutualsTotal}{viewerMutualsTruncated ? '+' : ''}
              </span>
              <span className={cn("text-[11px]", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                People you both follow
              </span>
            </div>
            <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
              {viewerMutuals.slice(0, 12).map((m) => {
                const mid = m.id || m.uid;
                const mName = resolveActorName([m.displayName, m.name, m.username], mid);
                const mAvatar = getSafeAvatarUrl(m.photoURL, mName, mid);
                const ring = vibeRingMap.get(mid);
                return (
                  <div
                    key={mid}
                    className={cn(
                      "min-h-[44px] px-2.5 py-1.5 rounded-xl border flex items-center gap-2 shrink-0 transition-colors",
                      isDark
                        ? "bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08]"
                        : "bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]"
                    )}
                  >
                    <ProfileAvatar
                      src={mAvatar}
                      name={mName}
                      userId={mid}
                      size={28}
                      shape="rounded"
                      hasStory={Boolean(ring?.hasStory)}
                      hasUnseen={Boolean(ring?.hasUnseen)}
                      onStoryPress={ring?.hasStory ? () => navigate('/stories', { state: { vibeUserId: mid } }) : undefined}
                      onPress={() => navigate(`/profile/${mid}`)}
                    />
                    <button
                      type="button"
                      onClick={() => navigate(`/profile/${mid}`)}
                      className={cn(
                        "min-h-[32px] text-xs font-semibold max-w-[120px] truncate cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded",
                        isDark ? "text-arv-ink-muted" : "text-arv-ink"
                      )}
                    >
                      {mName}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Loading State */}
        {(loading || loadingTab === activeTab) ? (
          <ConnectionsSkeleton isDark={isDark} />
        ) : !targetUserId ? (
          <div className="arv-glass-c rounded-3xl p-8 sm:p-12 text-center space-y-4 my-6">
            <div className={cn(
              "w-14 h-14 mx-auto rounded-2xl flex items-center justify-center border",
              isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]" : "bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] border-[var(--arv-brand-violet)]"
            )}>
              <Lock className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-bold">Sign in to view connections</h2>
              <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary max-w-md mx-auto">
                Sign in to browse followers, following, mutual friends, and network requests.
              </p>
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-xs text-onmedia bg-arvdoul-gradient whitespace-nowrap shrink-0 transition-opacity hover:opacity-90 cursor-pointer"
              >
                Sign In
              </button>
            </div>
          </div>
        ) : loadError ? (
          <div role="alert" className={cn(
            "rounded-3xl p-8 sm:p-12 text-center border space-y-4 my-6",
            isDark ? "bg-white/[0.025] backdrop-blur border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <div className={cn(
              "w-14 h-14 mx-auto rounded-2xl flex items-center justify-center border",
              isDark ? "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] border-[var(--arv-error)]"
            )}>
              <Users className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-bold">Could not load connections</h2>
              <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary max-w-md mx-auto">
                {loadError}
              </p>
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setRefreshNonce((n) => n + 1)}
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-xs text-onmedia bg-arvdoul-gradient whitespace-nowrap shrink-0 transition-opacity hover:opacity-90 cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : permissionDenied ? (
          /* Privacy Protected State */
          <div className={cn(
            "rounded-3xl p-8 sm:p-12 text-center border space-y-4 my-6",
            isDark ? "bg-white/[0.025] backdrop-blur border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <div className={cn(
              "w-14 h-14 mx-auto rounded-2xl flex items-center justify-center border",
              isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]" : "bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)] border-[var(--arv-brand-violet)]"
            )}>
              <Lock className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h2 className="text-base sm:text-lg font-bold">Connections Protected</h2>
              <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary max-w-md mx-auto">
                This account keeps its connection lists private.
              </p>
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => navigate(-1)}
                className={cn(
                  "min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-xs whitespace-nowrap shrink-0 transition-opacity hover:opacity-90 cursor-pointer",
                  isDark ? "bg-white/10 text-onmedia" : "bg-arv-surface-secondary text-arv-ink"
                )}
              >
                Return to Profile
              </button>
            </div>
          </div>
        ) : tabErrors[activeTab] ? (
          <div role="alert" className={cn(
            "rounded-3xl p-8 text-center border space-y-4 my-4",
            isDark ? "bg-white/[0.025] backdrop-blur border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <div className={cn(
              "w-12 h-12 mx-auto rounded-2xl flex items-center justify-center border",
              isDark ? "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] border-[var(--arv-error)]"
            )}>
              <Users className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm sm:text-base font-bold">Could not load {activeTabLabel.toLowerCase()}</h2>
              <p className="text-xs sm:text-sm text-arv-ink-secondary dark:text-arv-ink-secondary max-w-md mx-auto">
                {tabErrors[activeTab]}
              </p>
            </div>
            <div>
              <button
                type="button"
                onClick={() => setRefreshNonce((n) => n + 1)}
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-xs text-onmedia bg-arvdoul-gradient whitespace-nowrap shrink-0 transition-opacity hover:opacity-90 cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : currentItems.length === 0 ? (
          /* Empty State */
          <div className={cn(
            "py-16 text-center rounded-3xl border space-y-2.5 px-6",
            isDark ? "bg-white/[0.025] backdrop-blur border-white/[0.08]" : "bg-white border-arv-line"
          )}>
            <div className={cn(
              "w-12 h-12 mx-auto rounded-2xl flex items-center justify-center",
              isDark ? "bg-white/5 text-arv-ink-muted" : "bg-arv-surface-inset text-arv-ink-secondary"
            )}>
              <Users className="w-6 h-6" />
            </div>
            <h3 className={cn("text-sm font-bold", isDark ? "text-arv-ink-muted" : "text-arv-ink")}>
              {searchQuery ? 'No matching accounts' : `No ${activeTab === 'discover' ? 'suggestions' : activeTab} yet`}
            </h3>
            <p className="text-xs text-arv-ink-secondary max-w-sm mx-auto">
              {searchQuery
                ? `No account in this list matched "${searchQuery}".`
                : activeTab === 'followers'
                  ? 'People who follow this profile will appear here.'
                  : activeTab === 'following'
                    ? 'Accounts followed by this profile will appear here.'
                    : activeTab === 'requests'
                      ? 'Pending friend requests and follow requests will appear here.'
                      : activeTab === 'discover'
                        ? 'Suggested people and creators will appear here as your network grows.'
                        : 'Mutual friends who follow each other will appear here.'}
            </p>
            {activeTab !== 'discover' && activeTab !== 'requests' && hasMore[activeTab] && !searchQuery.trim() && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMoreTab === activeTab}
                  className={cn(
                    "min-h-[44px] px-5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                    isDark
                      ? "bg-white/[0.025] backdrop-blur border-white/[0.08] text-arv-ink-muted hover:bg-white/[0.07]"
                      : "bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  {loadingMoreTab === activeTab && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{loadingMoreTab === activeTab ? 'Loading more…' : 'Load more'}</span>
                </button>
              </div>
            )}
          </div>
        ) : activeTab === 'requests' ? (
          /* Pending Friend & Follow Requests View (Owner only) */
          <div className="space-y-5">
            {normalizedRequestItems.friend.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className={cn("text-xs font-bold uppercase tracking-wider", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                    Friend Requests · {normalizedRequestItems.friend.length}
                  </h2>
                </div>
                {normalizedRequestItems.friend.map((req) => {
                  const peer = req.peerProfile || {};
                  const peerId = req.fromUserId;
                  const peerName = resolveActorName([req.fromUserDisplayName, peer.displayName, peer.username], peerId);
                  const peerHandle = pickHandle([req.fromUserUsername, peer.username]) || deriveHandle(peerName);
                  const safeAvatar = getSafeAvatarUrl(req.fromUserPhotoURL || peer.photoURL, peerName, peerId);
                  const busy = requestBusyIds.has(req.id);
                  return (
                    <div
                      key={req.id}
                      className={cn(
                        "p-3.5 sm:p-4 rounded-2xl border transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-3",
                        isDark
                          ? cn("bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] hover:bg-white/[0.06] border-white/[0.08] hover:border-white/15", blurEnabled && "backdrop-blur")
                          : "bg-white hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_80%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:border-arv-line"
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <ProfileAvatar
                          src={safeAvatar}
                          name={peerName}
                          userId={peerId}
                          size={48}
                          shape="rounded"
                          isVerified={Boolean(peer.isVerified)}
                          hasStory={Boolean(vibeRingMap.get(peerId)?.hasStory)}
                          hasUnseen={Boolean(vibeRingMap.get(peerId)?.hasUnseen)}
                          onStoryPress={vibeRingMap.get(peerId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: peerId } }) : undefined}
                          onPress={() => navigate(`/profile/${peerId}`)}
                        />
                        <button
                          type="button"
                          onClick={() => navigate(`/profile/${peerId}`)}
                          className="min-w-0 flex-1 min-h-[44px] cursor-pointer text-left focus:outline-none focus:ring-2 focus:ring-arvdoul-purple rounded-xl"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className={cn("text-sm font-semibold truncate", isDark ? "text-onmedia" : "text-arv-ink")}>
                              {peerName}
                            </span>
                            {peer.isVerified && <Check className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-label="Verified" />}
                          </div>
                          <div className={cn("flex items-center gap-1.5 text-xs truncate", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                            {peerHandle && <span className="truncate">@{peerHandle}</span>}
                            <span aria-hidden="true">·</span>
                            <span>Wants to be friends</span>
                          </div>
                        </button>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondFriendRequest(req.id, true)}
                          className="min-h-[44px] px-3.5 rounded-xl bg-arvdoul-gradient text-onmedia text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 hover:brightness-110 transition-all"
                        >
                          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          <span>Accept</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondFriendRequest(req.id, false)}
                          className={cn(
                            "min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60 transition-colors",
                            isDark
                              ? "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-arv-ink-muted"
                              : "bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border-arv-line text-arv-ink"
                          )}
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Decline</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {normalizedRequestItems.follow.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-1">
                  <h2 className={cn("text-xs font-bold uppercase tracking-wider", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                    Follow Requests · {normalizedRequestItems.follow.length}
                  </h2>
                </div>
                {normalizedRequestItems.follow.map((req) => {
                  const peer = req.peerProfile || {};
                  const peerId = req.fromUserId;
                  const peerName = resolveActorName([req.fromUserDisplayName, peer.displayName, peer.username], peerId);
                  const peerHandle = pickHandle([req.fromUserUsername, peer.username]) || deriveHandle(peerName);
                  const safeAvatar = getSafeAvatarUrl(req.fromUserPhotoURL || peer.photoURL, peerName, peerId);
                  const busy = requestBusyIds.has(req.id);
                  return (
                    <div
                      key={req.id}
                      className={cn(
                        "p-3.5 sm:p-4 rounded-2xl border transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-3",
                        isDark
                          ? cn("bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] hover:bg-white/[0.06] border-white/[0.08] hover:border-white/15", blurEnabled && "backdrop-blur")
                          : "bg-white hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_80%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:border-arv-line"
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <ProfileAvatar
                          src={safeAvatar}
                          name={peerName}
                          userId={peerId}
                          size={48}
                          shape="rounded"
                          isVerified={Boolean(peer.isVerified)}
                          hasStory={Boolean(vibeRingMap.get(peerId)?.hasStory)}
                          hasUnseen={Boolean(vibeRingMap.get(peerId)?.hasUnseen)}
                          onStoryPress={vibeRingMap.get(peerId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: peerId } }) : undefined}
                          onPress={() => navigate(`/profile/${peerId}`)}
                        />
                        <button
                          type="button"
                          onClick={() => navigate(`/profile/${peerId}`)}
                          className="min-w-0 flex-1 min-h-[44px] cursor-pointer text-left focus:outline-none focus:ring-2 focus:ring-arvdoul-purple rounded-xl"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className={cn("text-sm font-semibold truncate", isDark ? "text-onmedia" : "text-arv-ink")}>
                              {peerName}
                            </span>
                            {peer.isVerified && <Check className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-label="Verified" />}
                          </div>
                          <div className={cn("flex items-center gap-1.5 text-xs truncate", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                            {peerHandle && <span className="truncate">@{peerHandle}</span>}
                            <span aria-hidden="true">·</span>
                            <span>Requested to follow you</span>
                          </div>
                        </button>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondFollowRequest(req.id, true)}
                          className="min-h-[44px] px-3.5 rounded-xl bg-arvdoul-gradient text-onmedia text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 hover:brightness-110 transition-all"
                        >
                          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRespondFollowRequest(req.id, false)}
                          className={cn(
                            "min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-60 transition-colors",
                            isDark
                              ? "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-arv-ink-muted"
                              : "bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border-arv-line text-arv-ink"
                          )}
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Decline</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          /* Connection List */
          <div className="space-y-2.5">
            {currentItems.map((rowUser, idx) => {
              const rowId = rowUser.id || rowUser.uid;
              const rowName = resolveActorName([rowUser.displayName, rowUser.name], rowId);
              const rowHandle = pickHandle([rowUser.username]) || deriveHandle(rowName);
              const safeAvatar = getSafeAvatarUrl(rowUser.photoURL, rowName, rowId);
              const rank = rowUser.level ? getRankTitle(rowUser.level) : null;
              const isSelf = Boolean(currentUserId && rowId === currentUserId);
              const isFriendRequested = sentFriendIds.has(rowId);
              const isFriendBusy = friendBusyIds.has(rowId);

              const rowLevel = rowUser.level != null && Number.isFinite(Number(rowUser.level)) ? Number(rowUser.level) : null;
              const rowFollowersUnlocked = Boolean(
                rowUser.isCreator || rowLevel === null || rowLevel >= LEVEL_GATES.publicFollowers
              );

              return (
                <Fragment key={rowId}>
                <div
                  className={cn(
                    "p-3.5 sm:p-4 rounded-2xl border transition-colors flex flex-wrap sm:flex-nowrap items-center justify-between gap-3",
                    isDark
                      ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] hover:bg-white/[0.06] border-white/[0.08] hover:border-white/15"
                      : "bg-white hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_80%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:border-arv-line"
                  )}
                >
                  {/* Left: Avatar (with active Vibe Ring when available) + Identity */}
                  <div className="flex items-center gap-3 min-w-[200px] flex-1">
                    <ProfileAvatar
                      src={safeAvatar}
                      name={rowName}
                      userId={rowId}
                      size={48}
                      shape="rounded"
                      hasStory={Boolean(vibeRingMap.get(rowId)?.hasStory)}
                      hasUnseen={Boolean(vibeRingMap.get(rowId)?.hasUnseen)}
                      onStoryPress={vibeRingMap.get(rowId)?.hasStory ? () => navigate('/stories', { state: { vibeUserId: rowId } }) : undefined}
                      onPress={() => navigate(`/profile/${rowId}`)}
                    />
                    <button
                      type="button"
                      onClick={() => navigate(`/profile/${rowId}`)}
                      className="min-w-0 flex-1 min-h-[44px] cursor-pointer text-left focus:outline-none focus:ring-2 focus:ring-arvdoul-purple rounded-xl"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className={cn(
                          "text-sm font-semibold truncate",
                          isDark ? "text-onmedia" : "text-arv-ink"
                        )}>
                          {rowName}
                        </span>
                        {rowUser.isVerified && (
                          <Check className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" aria-label="Verified" />
                        )}
                        {!isSelf && rowUser.isFollower && activeTab !== 'followers' && (
                          <span className={cn(
                            "text-[10px] font-semibold px-1.5 py-0.5 rounded-md",
                            isDark ? "bg-white/[0.07] text-arv-ink-muted" : "bg-arv-surface-inset text-arv-ink-secondary"
                          )}>
                            Follows you
                          </span>
                        )}
                      </div>

                      <div className={cn(
                        "flex items-center gap-1.5 text-xs truncate",
                        isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary"
                      )}>
                        {rowHandle && <span className="truncate">@{rowHandle}</span>}
                        {rank && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className={cn(
                              "font-medium truncate",
                              isDark ? "text-[var(--arv-warning)]" : "text-[var(--arv-warning)]"
                            )}>
                              {rank}
                            </span>
                          </>
                        )}
                        {rowUser.isCreator && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className={cn(
                              "font-medium shrink-0",
                              isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]"
                            )}>
                              Creator
                            </span>
                          </>
                        )}
                      </div>

                      {rowUser.bio && (
                        <p className={cn(
                          "text-xs line-clamp-1 mt-0.5",
                          isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary"
                        )}>
                          {rowUser.bio}
                        </p>
                      )}
                    </button>
                  </div>

                  {/* Right Actions */}
                  <div className="flex items-center gap-2 shrink-0 ml-auto">
                    {!isSelf && (activeTab === 'discover' || !rowFollowersUnlocked) && activeTab !== 'friends' && (
                      <button
                        type="button"
                        onClick={() => handleFriendRequestToggle(rowId)}
                        disabled={isFriendBusy}
                        className={cn(
                          "min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                          isFriendRequested
                            ? isDark
                              ? "bg-white/[0.06] border-white/15 text-arv-ink-muted hover:bg-white/10"
                              : "bg-arv-surface-inset border-arv-line text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                            : isDark
                              ? "bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] text-[var(--arv-brand-violet)] hover:bg-[color-mix(in_srgb,var(--arv-surface-selected)_25%,transparent)]"
                              : "bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)]"
                        )}
                      >
                        {isFriendBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : isFriendRequested ? (
                          <>
                            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Friend Sent</span>
                          </>
                        ) : (
                          <>
                            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Add Friend</span>
                          </>
                        )}
                      </button>
                    )}

                    {!isSelf && isOwner && activeTab === 'friends' && (
                      <button
                        type="button"
                        onClick={() => handleRemoveFriend(rowId)}
                        disabled={isFriendBusy}
                        aria-label={`Remove ${rowName} from friends`}
                        title="Remove friend"
                        className={cn(
                          "min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer shrink-0 disabled:opacity-60",
                          isDark
                            ? "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)]"
                            : "bg-[color-mix(in_srgb,var(--arv-error)_5%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] text-[var(--arv-error)]"
                        )}
                      >
                        {isFriendBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserX className="w-4 h-4" aria-hidden="true" />}
                      </button>
                    )}

                    {!isSelf && (
                      <button
                        type="button"
                        onClick={() => navigate(`/messages/new?to=${rowId}`)}
                        className={cn(
                          "min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer shrink-0",
                          isDark
                            ? "bg-white/[0.05] hover:bg-white/10 border-white/10 text-arv-ink-muted hover:text-onmedia"
                            : "bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border-arv-line text-arv-ink"
                        )}
                        title="Direct Message"
                        aria-label="Direct Message"
                      >
                        <MessageCircle className="w-4 h-4" />
                      </button>
                    )}

                    {!isSelf && (
                      <FollowButton
                        isFollowing={rowUser.isFollowing}
                        isFollower={Boolean(rowUser.isFollower || (isOwner && activeTab === 'followers'))}
                        requested={rowUser.requestStatus === 'pending'}
                        loading={followBusyIds.has(rowId)}
                        onFollow={() => handleFollowToggle(rowId, false)}
                        onUnfollow={() => handleFollowToggle(rowId, true)}
                        onCancelRequest={() => handleCancelRequest(rowId)}
                        theme={theme}
                        size="sm"
                      />
                    )}
                  </div>
                </div>
                {activeTab === 'discover' && idx === 2 && !searchQuery.trim() && (
                  <SponsoredPostCard placement="explore" />
                )}
                </Fragment>
              );
            })}

            {/* Cursor Pagination Load More */}
            {activeTab !== 'discover' && activeTab !== 'requests' && hasMore[activeTab] && !searchQuery.trim() && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMoreTab === activeTab}
                  className={cn(
                    "min-h-[44px] px-5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60",
                    isDark
                      ? "bg-white/[0.025] backdrop-blur border-white/[0.08] text-arv-ink-muted hover:bg-white/[0.07]"
                      : "bg-white border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  {loadingMoreTab === activeTab && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{loadingMoreTab === activeTab ? 'Loading more…' : 'Load more'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
