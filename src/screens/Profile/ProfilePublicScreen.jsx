import { logger as __log } from '../../utils/Logger.js';
import { adaptiveTimeoutMs } from '../../utils/networkQuality.js';
import { logIgnored } from '../../utils/logIgnored.js';
/**
 * Production-grade public profile viewing screen for other creators & users.
 * Rebuilt to perfectly match the uploaded design specifications across Light and Dark themes.
 * Fully integrated with real system data, server-authoritative level & progression,
 * optimistic follow/unfollow, direct messaging, coin tipping modal, mutual friends,
 * social connections, featured creations, and responsive layout.
 * 
 * @component
 */

import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { useParams, useNavigate } from 'react-router-dom';
import { Lock, UserPlus, UserX, ShieldAlert, RefreshCw, Coins, Gift } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { useProfileStore } from '../../store/profileStore';
import { cn } from '../../lib/utils';
import {
  pickDisplayName,
  deriveProfileIdentity,
  projectProfileForViewer,
  resolveCreatorFlag,
  OFFLINE_PRESENCE,
} from '../../services/profileReadModel.js';
import { shareProfile } from '../../utils/shareUtils';
import { resolveCapabilities } from '../../services/profileCapabilityEngine';
import { getUserService } from '../../services/userService.js';
import { PROFILE_TABS } from '../../config/profileContracts.js';
import { LEVEL_GATES } from '../../shared/levelConfig.cjs';
import { unknownNumber } from '../../lib/unknownNumber';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useConfirm } from '../../components/Shared/ConfirmProvider.jsx';
import { prefetchRoute } from '../../utils/routePrefetcher.js';

// Modular Profile Components
import ProfileHeroSection from '../../components/profile/ProfileHeroSection';
import ProfileProgression from '../../components/profile/ProfileProgression';
import ProfileMutualFriends from '../../components/profile/ProfileMutualFriends';
import ProfileMetricsGrid from '../../components/profile/ProfileMetricsGrid';
import ProfileHighlightsSection from '../../components/profile/ProfileHighlightsSection';
import ProfileFeaturedSection from '../../components/profile/ProfileFeaturedSection';
import ProfileTabsBar from '../../components/profile/ProfileTabsBar';
import ProfilePinnedPosts from '../../components/profile/ProfilePinnedPosts';
import ProfileFeedGrid from '../../components/profile/ProfileFeedGrid';
import { ProfileSkeleton } from '../../components/UI/Skeleton.jsx';

const lazyDefault = (loader) => lazy(async () => {
  const mod = await loader();
  const comp = mod?.default?.default || mod?.default || Object.values(mod || {}).find(
    (v) => typeof v === 'function' || (v && typeof v === 'object' && v.$$typeof)
  );
  return { default: comp };
});

// Modals (lazy-loaded on demand to reduce memory footprint)
const ProfileTipModal = lazyDefault(() => import('../../components/profile/ProfileTipModal'));
const ProfileQRCodeModal = lazyDefault(() => import('../../components/profile/ProfileQRCodeModal'));
const ProfileQRScannerModal = lazyDefault(() => import('../../components/profile/ProfileQRScannerModal'));
const ProfileOptionsMenu = lazyDefault(() => import('../../components/profile/ProfileOptionsMenu'));
const ProfileVerificationModal = lazyDefault(() => import('../../components/profile/ProfileVerificationModal'));

export default function ProfilePublicScreen() {
  const { userId } = useParams();
  const navigate = useNavigate();
  const { user: currentUser, authInitialized } = useAuth();
  const currentUserId = currentUser?.uid || null;
  const routeUserId = userId ? String(userId).replace(/^@/, '').trim() : '';
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const theme = (rawTheme === 'dark' || rawTheme === 'midnight')
    ? rawTheme
    : (resolvedTheme || (ctxIsDark ? 'dark' : 'light'));
  const isDark = Boolean(ctxIsDark || theme === 'dark' || theme === 'midnight');
  const { blurEnabled } = useAdaptiveMaterial();
  const confirm = useConfirm();
  const stateCardClass = 'arv-glass-c';

  // Read state authoritatively from Profile Store
  const storeProfile = useProfileStore((state) => state.profile);
  const storePosts = useProfileStore((state) => state.posts);
  const storePostsCount = useProfileStore((state) => state.postsCount);
  const storePostsLikesCount = useProfileStore((state) => state.postsLikesCount);
  const storeFriendCount = useProfileStore((state) => state.friendCount);
  const storePostsLoading = useProfileStore((state) => state.postsLoading);
  const storePostsError = useProfileStore((state) => state.postsError);
  const storePostsHasMore = useProfileStore((state) => state.postsHasMore);
  const storePostsCursor = useProfileStore((state) => state.postsCursor);
  const storeLoading = useProfileStore((state) => state.loading);
  const storeError = useProfileStore((state) => state.error);
  const storeFollowStatus = useProfileStore((state) => state.followStatus);
  const storeFollowLoading = useProfileStore((state) => state.followLoading);
  const storeMutualFriends = useProfileStore((state) => state.mutualFriends);
  const storeMutualFriendsResolved = useProfileStore((state) => state.mutualFriendsResolved);
  const storeMutualFriendsTotal = useProfileStore((state) => state.mutualFriendsTotal);
  const storeMutualFriendsTruncated = useProfileStore((state) => state.mutualFriendsTruncated);
  const storeHighlights = useProfileStore((state) => state.highlights);
  const storeStories = useProfileStore((state) => state.stories);
  const storeStoriesLoading = useProfileStore((state) => state.storiesLoading);
  const storeTaggedPosts = useProfileStore((state) => state.taggedPosts);
  const storeTaggedLoading = useProfileStore((state) => state.taggedLoading);

  const [localLoading, setLocalLoading] = useState(() => {
    if (!routeUserId) return false;
    const normalized = routeUserId.toLowerCase();
    const state = useProfileStore.getState();
    const p = state.profile;
    const matched = Boolean(
      p &&
      !state.error &&
      (
        String(p.id || '').toLowerCase() === normalized ||
        String(p.uid || '').toLowerCase() === normalized ||
        (p.username && String(p.username).replace(/^@/, '').toLowerCase() === normalized)
      )
    );
    return !matched;
  });
  const [settledRouteKey, setSettledRouteKey] = useState(null);
  const [friendshipStatus, setFriendshipStatus] = useState('none'); // 'none' | 'pending' | 'received' | 'friends'
  const [pendingRequestId, setPendingRequestId] = useState(null);
  const [friendRequestLoading, setFriendRequestLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('posts');
  const [relationship, setRelationship] = useState(null);
  const [relationshipResolved, setRelationshipResolved] = useState(false);
  const [relationshipError, setRelationshipError] = useState(false);
  const [sharedCommunities, setSharedCommunities] = useState([]);
  const [viewMode, setViewMode] = useState(() => {
    try {
      return localStorage.getItem('arvdoul_profile_view_mode') || 'grid';
    } catch {
      return 'grid';
    }
  });

  const handleViewModeChange = useCallback((mode) => {
    setViewMode(mode);
    try {
      localStorage.setItem('arvdoul_profile_view_mode', mode);
    } catch (error) { logIgnored('src/screens/Profile/ProfilePublicScreen.jsx:139')(error);
      /* view-mode persistence is a preference, not state */
    }
  }, []);
  
  // Modals
  const [showTipModal, setShowTipModal] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [showOptionsMenu, setShowOptionsMenu] = useState(false);
  const [showVerificationModal, setShowVerificationModal] = useState(false);

  const activeTargetKeyRef = useRef(null);

  const loadPublicProfile = useCallback(async (isMountedRef = { current: true }, { refresh = false } = {}) => {
    if (!authInitialized) {
      setLocalLoading(true);
      return;
    }
    const cleanUserId = userId ? String(userId).replace(/^@/, '').trim() : '';
    if (!cleanUserId) {
      if (isMountedRef.current) setLocalLoading(false);
      return;
    }

    const normalizedTarget = cleanUserId.toLowerCase();
    const isSameTargetRefresh = Boolean(
      activeTargetKeyRef.current === normalizedTarget
    );
    activeTargetKeyRef.current = normalizedTarget;
    const currentStore = useProfileStore.getState();
    const cachedProfile = currentStore.profile;
    const hasMatchedStore = Boolean(
      cachedProfile &&
      !currentStore.error &&
      (
        String(cachedProfile.id || '').toLowerCase() === normalizedTarget ||
        String(cachedProfile.uid || '').toLowerCase() === normalizedTarget ||
        (cachedProfile.username && String(cachedProfile.username).replace(/^@/, '').toLowerCase() === normalizedTarget)
      )
    );

    if (!hasMatchedStore) {
      setLocalLoading(true);
    } else if (refresh) {
      setLocalLoading(true);
    }
    if (!isSameTargetRefresh) {
      setRelationship(null);
      setRelationshipResolved(false);
      setRelationshipError(false);
      setSharedCommunities([]);
      setFriendshipStatus('none');
      setPendingRequestId(null);
      setFriendRequestLoading(false);
      setShowTipModal(false);
      setShowQrModal(false);
      setShowScannerModal(false);
      setShowOptionsMenu(false);
      setShowVerificationModal(false);
    }
    // Always clear a previous relationship error when a load starts. Keying
    // this on `relationshipError` inside a memoized callback with stale deps
    // left the error screen permanent after a successful retry.
    setRelationshipError(false);

    const safetyTimer = setTimeout(() => {
      if (isMountedRef.current) setLocalLoading(false);
    }, adaptiveTimeoutMs(6000));

    try {
      const userService = getUserService();
      const matchedKnownUid = hasMatchedStore ? (cachedProfile.id || cachedProfile.uid || null) : null;
      const speculativeUid = matchedKnownUid || (/^[A-Za-z0-9]{20,40}$/.test(cleanUserId) ? cleanUserId : null);
      const provisionalRel = currentUserId && speculativeUid && speculativeUid !== currentUserId
        ? userService.peekRelationshipState?.(currentUserId, speculativeUid)
        : null;
      if (provisionalRel && isMountedRef.current) {
        setRelationship(provisionalRel);
        useProfileStore.setState((state) => {
          state.followStatus = {
            isFollowing: Boolean(provisionalRel.isFollowing),
            isFollower: Boolean(provisionalRel.isFollower),
            requestStatus: provisionalRel.requestStatus || null,
          };
          state.followStatusTargetId = speculativeUid;
        });
      }
      const speculativeRelPromise = (currentUserId && speculativeUid && speculativeUid !== currentUserId)
        ? userService.getRelationshipState(currentUserId, speculativeUid).catch((err) => {
            __log.warn('[ProfilePublicScreen] speculative relationship read failed', { error: err?.message });
            return null;
          })
        : null;

      // 1. Fetch user profile via store (returns immediately on SWR hit unless explicit refresh)
      await useProfileStore.getState().loadProfile(cleanUserId, currentUserId, refresh ? { force: true } : {});
      const { profile: currentProfile, error: profileError } = useProfileStore.getState();
      if (profileError && !currentProfile?.username) {
        return;
      }

      const resolvedUid = currentProfile?.id || currentProfile?.uid || cleanUserId;
      const store = useProfileStore.getState();

      // 2. Verify relationship before rendering content/actions, then paint immediately
      // while posts, highlights, and stories stream into their section skeletons.
      if (currentUserId && resolvedUid !== currentUserId) {
        // The profile read already resolved the relationship to apply privacy
        // projection. Reuse it instead of paying a second graph round trip
        // before the profile can paint.
        const profileRel = currentProfile?.relationshipResolved
          ? {
              isFollowing: Boolean(currentProfile.isFollowing),
              isFollower: Boolean(currentProfile.isFollower),
              isMutualFriend: Boolean(currentProfile.isMutualFriend),
              isBlocking: Boolean(currentProfile.isBlocking ?? currentProfile.isBlockedByViewer),
              isBlockedBy: Boolean(currentProfile.isBlockedBy ?? currentProfile.isBlockedByTarget),
              isMuted: Boolean(currentProfile.isMuted),
              isRestricted: Boolean(currentProfile.isRestricted),
              requestStatus: currentProfile.requestStatus || null,
            }
          : null;
        const precomputedRel = profileRel || (speculativeRelPromise && resolvedUid === speculativeUid
          ? await speculativeRelPromise
          : null);
        const relSettled = precomputedRel
          ? [{ status: 'fulfilled', value: precomputedRel }]
          : await Promise.allSettled([
              userService.getRelationshipState(currentUserId, resolvedUid),
            ]);

        // A failed safety-graph read is not equivalent to "no block". Do not
        // issue content/list queries or render relationship actions until the
        // graph has been resolved successfully.
        if (relSettled[0].status !== 'fulfilled' || !relSettled[0].value) {
          if (isMountedRef.current) setRelationshipError(true);
          return;
        }
        const rel = relSettled[0].value;
        useProfileStore.setState((state) => {
          state.followStatus = {
            isFollowing: Boolean(rel.isFollowing),
            isFollower: Boolean(rel.isFollower),
            requestStatus: rel.requestStatus || null,
          };
          state.followStatusTargetId = resolvedUid;
        });
        if (isMountedRef.current) {
          setRelationship(rel);
          setRelationshipResolved(true);
          setLocalLoading(false);
        }

        if (rel.isBlockedBy || rel.isBlocking) {
          return;
        }

        const loadCaps = resolveCapabilities({
          viewer: currentUserId ? { uid: currentUserId } : null,
          target: currentProfile || { uid: resolvedUid },
          relationship: rel || {},
        });
        const postLoadOpts = {
          limit: 12,
          profile: currentProfile,
          viewerId: currentUserId,
          isFollowing: Boolean(rel.isFollowing),
          isMutualFriend: Boolean(rel.isMutualFriend),
          constrainAuthorIsPrivate: currentProfile?.isPrivate ? !rel.isFollowing : true,
          ...(refresh ? { force: true } : {}),
        };
        const loadSharedCommunities = () => {
          if (!loadCaps.canViewCommunities) return;
          import('../../services/communityService.js')
            .then(({ getCommunityService }) => getCommunityService().getSharedCommunities(currentUserId, resolvedUid))
            .then((list) => {
              if (isMountedRef.current && Array.isArray(list)) setSharedCommunities(list);
            })
            .catch(logIgnored('src/screens/Profile/ProfilePublicScreen.jsx:getSharedCommunities'));
        };
        const areFriends = Boolean(rel.isMutualFriend);
        if (areFriends) {
          if (isMountedRef.current) setFriendshipStatus('friends');
          loadSharedCommunities();
          if (loadCaps.canViewContent) {
            void Promise.allSettled([
              store.loadPosts(resolvedUid, postLoadOpts),
              store.loadHighlights(resolvedUid),
              store.loadStories(resolvedUid),
            ]).then((results) => {
              results.forEach((result, index) => {
                if (result.status === 'rejected') {
                  __log.warn('[ProfilePublicScreen] profile section load failed', {
                    section: ['posts', 'highlights', 'stories'][index],
                    error: result.reason?.message,
                  });
                }
              });
            });
          }
        } else {
          loadSharedCommunities();
          const secondaryTasksList = [
            userService.getFriendRequestStatus(currentUserId, resolvedUid),
          ];
          if (loadCaps.canViewContent) {
            secondaryTasksList.push(
              store.loadPosts(resolvedUid, postLoadOpts),
              store.loadHighlights(resolvedUid),
              store.loadStories(resolvedUid),
            );
          }
          const [reqResult] = await Promise.allSettled(secondaryTasksList);
          if (reqResult?.status === 'fulfilled' && reqResult.value) {
            const requestState = reqResult.value;
            if (isMountedRef.current) {
              if (requestState.sent) {
                setFriendshipStatus('pending');
                setPendingRequestId(requestState.sent.id);
              } else if (requestState.received) {
                setFriendshipStatus('received');
                setPendingRequestId(requestState.received.id);
              } else {
                setFriendshipStatus('none');
              }
            }
          } else {
            __log.warn('Friend request status could not be verified:', reqResult?.reason);
            if (isMountedRef.current) setFriendshipStatus('none');
          }
        }
      } else {
        if (isMountedRef.current) {
          setRelationshipResolved(true);
          setLocalLoading(false);
        }
        const isSelfOwner = Boolean(currentUserId && resolvedUid === currentUserId);
        const guestOrSelfCaps = resolveCapabilities({
          viewer: currentUserId ? { uid: currentUserId } : null,
          target: currentProfile || { uid: resolvedUid },
          relationship: { isOwner: isSelfOwner },
        });
        if (guestOrSelfCaps.canViewContent) {
          void Promise.allSettled([
            store.loadPosts(resolvedUid, {
              limit: 12,
              profile: currentProfile,
              viewerId: currentUserId,
              constrainAuthorIsPrivate: isSelfOwner ? false : true,
              ...(refresh ? { force: true } : {}),
            }),
            store.loadHighlights(resolvedUid),
            store.loadStories(resolvedUid),
          ]).then((results) => {
            results.forEach((result, index) => {
              if (result.status === 'rejected') {
                __log.warn('[ProfilePublicScreen] profile section load failed', {
                  section: ['posts', 'highlights', 'stories'][index],
                  error: result.reason?.message,
                });
              }
            });
          });
        }
      }
    } catch (err) {
      __log.warn('Public profile fetch error:', err);
    } finally {
      clearTimeout(safetyTimer);
      if (isMountedRef.current) {
        setLocalLoading(false);
        setSettledRouteKey(cleanUserId.toLowerCase());
      }
    }
  }, [userId, currentUserId, authInitialized]);

  const handleRefreshPublicProfile = useCallback(() => {
    return loadPublicProfile({ current: true }, { refresh: true });
  }, [loadPublicProfile]);

  // Load profile and related data using useProfileStore
  useEffect(() => {
    const isMountedRef = { current: true };
    loadPublicProfile(isMountedRef, { refresh: false });
    return () => { isMountedRef.current = false; };
  }, [loadPublicProfile]);

  // Ensure visiting another profile NEVER flashes a previously cached owner/other profile
  const isMatchingTarget = useMemo(() => {
    if (!storeProfile || !routeUserId) return false;
    const normalizedRoute = routeUserId.toLowerCase();
    const idMatch =
      String(storeProfile.id || '').toLowerCase() === normalizedRoute ||
      String(storeProfile.uid || '').toLowerCase() === normalizedRoute;
    const usernameMatch =
      Boolean(storeProfile.username) &&
      String(storeProfile.username).replace(/^@/, '').toLowerCase() === normalizedRoute;
    return idMatch || usernameMatch;
  }, [storeProfile, routeUserId]);

  const profileData = isMatchingTarget ? storeProfile : null;
  const posts = useMemo(() => (isMatchingTarget ? storePosts : []), [isMatchingTarget, storePosts]);
  const postsCountForTarget = isMatchingTarget ? storePostsCount : null;
  const likesCountForTarget = isMatchingTarget ? storePostsLikesCount : null;
  const friendCountForTarget = isMatchingTarget ? storeFriendCount : null;
  const mutualFriends = isMatchingTarget ? storeMutualFriends : [];
  const mutualFriendsResolved = isMatchingTarget ? storeMutualFriendsResolved : false;
  const mutualFriendsTotal = isMatchingTarget ? storeMutualFriendsTotal : null;
  const mutualFriendsTruncated = isMatchingTarget ? storeMutualFriendsTruncated : false;
  const highlightsForTarget = isMatchingTarget ? storeHighlights : [];
  const storiesForTarget = isMatchingTarget ? storeStories : [];
  const taggedPostsForTarget = isMatchingTarget ? storeTaggedPosts : [];
  const routePending = Boolean(routeUserId && !isMatchingTarget && settledRouteKey !== routeUserId.toLowerCase());
  const loading = localLoading || storeLoading || routePending;
  const isSyncingPublic = Boolean(profileData && (loading || storePostsLoading));

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('arvdoul:sync_progress', {
      detail: { source: 'profile-public', active: isSyncingPublic },
    }));
    return () => {
      window.dispatchEvent(new CustomEvent('arvdoul:sync_progress', {
        detail: { source: 'profile-public', active: false },
      }));
    };
  }, [isSyncingPublic]);

  const targetUid = profileData?.id || profileData?.uid || routeUserId;
  const handleLoadMorePosts = useCallback(() => {
    if (!targetUid) return;
    useProfileStore.getState().loadMorePosts(targetUid);
  }, [targetUid]);
  // Only the resolved relationship graph is authoritative. A profile's
  // denormalized isFollowing field can be stale and must not enable actions.
  const isFollowing = Boolean(
    isMatchingTarget && currentUserId && (relationship?.isFollowing ?? storeFollowStatus?.isFollowing ?? false)
  );
  // A private target records a pending follow request rather than an edge; the
  // control must show "Requested" (and offer withdrawal), not "Follow".
  const requestStatus = isMatchingTarget && currentUserId
    ? (relationship?.requestStatus ?? storeFollowStatus?.requestStatus ?? null)
    : null;
  const isFollower = Boolean(
    isMatchingTarget && currentUserId && (relationship?.isFollower ?? storeFollowStatus?.isFollower ?? false)
  );
  const followLoading = storeFollowLoading;

  const handleSafeBack = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/home', { replace: true });
    }
  }, [navigate]);

  const reloadTargetPosts = useCallback((uid, opts = {}) => {
    if (!uid) return Promise.resolve();
    const targetProf = opts.profile ?? profileData ?? useProfileStore.getState().profile;
    const resolvedFollowing = opts.isFollowing ?? isFollowing;
    const isOwnerViewer = Boolean(currentUserId && uid === currentUserId);
    const canViewPrivatePosts = Boolean(isOwnerViewer || (targetProf?.isPrivate && resolvedFollowing));
    return useProfileStore.getState().loadPosts(uid, {
      limit: opts.limit || 12,
      profile: targetProf,
      viewerId: currentUserId,
      isFollowing: Boolean(resolvedFollowing),
      constrainAuthorIsPrivate: !canViewPrivatePosts,
      ...(opts.force ? { force: true } : {}),
    });
  }, [profileData, isFollowing, currentUserId]);

  // Optimistic Follow / Unfollow / Withdraw-request via Profile Store
  const handleFollowToggle = useCallback(async () => {
    if (!currentUserId) {
      toast.error('Please sign in to follow this creator');
      navigate('/login');
      return;
    }

    const targetUid = profileData?.id || profileData?.uid || routeUserId;
    if (!targetUid || targetUid === currentUserId) return;

    if (requestStatus === 'pending') {
      const cancelRes = await useProfileStore.getState().cancelFollowRequest(currentUserId, targetUid);
      if (cancelRes?.success === false) return;
      setRelationship(prev => prev ? { ...prev, isFollowing: false, isMutualFriend: false, requestStatus: null } : null);
      return;
    }

    if (isFollowing) {
      const unfollowRes = await useProfileStore.getState().unfollow(currentUserId, targetUid);
      if (unfollowRes?.success === false) return;
      setRelationship(prev => prev ? { ...prev, isFollowing: false, isMutualFriend: false, requestStatus: null } : null);
      setFriendshipStatus('none');
      getUserService().getFriendRequestStatus(currentUserId, targetUid).then((reqState) => {
        if (reqState?.sent) {
          setFriendshipStatus('pending');
          setPendingRequestId(reqState.sent.id);
        } else if (reqState?.received) {
          setFriendshipStatus('received');
          setPendingRequestId(reqState.received.id);
        }
      }).catch(logIgnored('src/screens/Profile/ProfilePublicScreen.jsx:389'));
    } else {
      const followRes = await useProfileStore.getState().follow(currentUserId, targetUid);
      if (followRes?.success === false) return;
      // The service may have created a pending request instead of an edge; read
      // the store's truthful post-call state rather than assuming "following".
      const store = useProfileStore.getState();
      const next = store.followStatus;
      const nextIsFollowing = Boolean(next?.isFollowing);
      setRelationship(prev => {
        if (!prev) return null;
        return {
          ...prev,
          isFollowing: nextIsFollowing,
          isMutualFriend: Boolean(nextIsFollowing && prev.isFollower),
          requestStatus: next?.requestStatus ?? null,
        };
      });
      if (nextIsFollowing) {
        if (relationship?.isFollower) {
          setFriendshipStatus('friends');
        }
        reloadTargetPosts(targetUid, { limit: 30, profile: profileData, isFollowing: true, force: true });
        store.loadHighlights(targetUid);
        store.loadStories(targetUid);
        store.loadMutualFriends(currentUserId, targetUid);
      }
    }
  }, [currentUserId, isFollowing, requestStatus, relationship?.isFollower, profileData, routeUserId, navigate, reloadTargetPosts]);

  const handleRemoveFriend = useCallback(async () => {
    if (!currentUser?.uid) return;
    const friendTargetUid = profileData?.id || profileData?.uid || routeUserId;
    if (!friendTargetUid) return;
    const targetLabel = profileData?.username ? `@${profileData.username}` : 'this citizen';
    const ok = await confirm({
      title: 'Remove friend?',
      description: `This removes your mutual friendship with ${targetLabel}. You can send a new friend request later.`,
      confirmText: 'Remove friend',
      tone: 'danger',
    });
    if (!ok) return;
    setFriendRequestLoading(true);
    try {
      const { getUserService } = await import('../../services/userService.js');
      await getUserService().removeFriend(currentUser.uid, friendTargetUid);
      setFriendshipStatus('none');
      setPendingRequestId(null);
      setRelationship((prev) => ({
        ...(prev || {}),
        isFollowing: false,
        isFollower: false,
        isMutualFriend: false,
        requestStatus: null,
      }));
      useProfileStore.setState((s) => {
        if (s.followStatusTargetId === friendTargetUid || (s.profile?.uid || s.profile?.id) === friendTargetUid) {
          s.followStatus = {
            ...(s.followStatus || {}),
            isFollowing: false,
            isFollower: false,
            isMutualFriend: false,
            requestStatus: null,
          };
        }
      });
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { targetUid: friendTargetUid, action: 'removed' },
      }));
      toast.success(`Removed ${targetLabel} from friends`);
      const store = useProfileStore.getState();
      store.loadProfile(friendTargetUid, currentUser.uid, { force: true });
    } catch (e) {
      __log.error('Remove friend error:', e);
      toast.error(e?.message || 'Could not remove this friend');
    } finally {
      setFriendRequestLoading(false);
    }
  }, [currentUser?.uid, profileData, routeUserId, confirm]);

  // Handle Friend Request Toggle (For Newcomer level 1-2 profiles)
  const handleFriendRequestToggle = useCallback(async () => {
    if (!currentUser?.uid) {
      toast.error('Please sign in to send a friend request');
      navigate('/login');
      return;
    }

    // The route param may be a `@handle`; friend requests are keyed on the
    // resolved uid, so using the raw param filed them under the wrong document
    // id (and the accept/cancel paths then never matched).
    const friendTargetUid = profileData?.id || profileData?.uid || routeUserId;
    if (!friendTargetUid || friendTargetUid === currentUser.uid) return;

    const targetLabel = profileData?.username ? `@${profileData.username}` : 'this citizen';

    if (friendshipStatus === 'friends') {
      toast.info(`You and ${targetLabel} are already friends!`);
      return;
    }

    if (friendshipStatus === 'pending') {
      toast.info('Friend request already sent. Waiting for acceptance.');
      return;
    }
    setFriendRequestLoading(true);
    try {
      const userServiceModule = await import('../../services/userService.js');
      const userService = userServiceModule.getUserService();

      if (friendshipStatus === 'received' && pendingRequestId) {
        await userService.acceptFriendRequest(pendingRequestId, currentUser.uid);
        setFriendshipStatus('friends');
        setPendingRequestId(null);
        setRelationship((prev) => ({
          ...(prev || {}),
          isFollowing: true,
          isFollower: true,
          isMutualFriend: true,
          requestStatus: null,
        }));
        window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
          detail: { targetUid: friendTargetUid, action: 'accepted', requestId: pendingRequestId },
        }));
        const store = useProfileStore.getState();
        useProfileStore.setState((s) => {
          if (s.followStatusTargetId === friendTargetUid || (s.profile?.uid || s.profile?.id) === friendTargetUid) {
            s.followStatusTargetId = friendTargetUid;
            s.followStatus = {
              ...(s.followStatus || {}),
              isFollowing: true,
              isFollower: true,
              isMutualFriend: true,
              requestStatus: null,
            };
          }
        });
        store.loadProfile(friendTargetUid, currentUser.uid, { force: true });
        reloadTargetPosts(friendTargetUid, { limit: 30, profile: profileData, isFollowing: true, force: true });
        store.loadHighlights(friendTargetUid);
        store.loadStories(friendTargetUid);
        toast.success(`You and ${targetLabel} are now friends!`);
      } else if (friendshipStatus === 'none') {
        const res = await userService.sendFriendRequest(currentUser.uid, friendTargetUid);
        if (res?.alreadyFriends) {
          setFriendshipStatus('friends');
          toast.info(`You and ${targetLabel} are already friends!`);
        } else {
          setFriendshipStatus('pending');
          if (res?.requestId) setPendingRequestId(res.requestId);
          window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
            detail: { targetUid: friendTargetUid, action: 'sent', requestId: res?.requestId || null },
          }));
          toast.success(`Friend request sent to ${targetLabel}`);
        }
      }
    } catch (e) {
      __log.error('Friend request error:', e);
      toast.error(e?.message || 'Could not process friend request');
    } finally {
      setFriendRequestLoading(false);
    }
  }, [currentUser?.uid, friendshipStatus, pendingRequestId, profileData, routeUserId, navigate, reloadTargetPosts]);

  // Withdraw an outgoing friend request. `cancelFriendRequest` had no caller,
  // so a sent request was a permanent dead-end.
  const handleCancelFriendRequest = useCallback(async () => {
    if (!currentUser?.uid) return;
    const friendTargetUid = profileData?.id || profileData?.uid || routeUserId;
    if (!friendTargetUid) return;
    setFriendRequestLoading(true);
    try {
      const { getUserService } = await import('../../services/userService.js');
      await getUserService().cancelFriendRequest(currentUser.uid, friendTargetUid);
      setFriendshipStatus('none');
      setPendingRequestId(null);
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { targetUid: friendTargetUid, action: 'cancelled' },
      }));
      toast.success('Friend request withdrawn.');
    } catch (e) {
      toast.error(e?.message || 'Could not withdraw the friend request.');
    } finally {
      setFriendRequestLoading(false);
    }
  }, [currentUser?.uid, profileData?.id, profileData?.uid, routeUserId]);

  const handleDeclineFriendRequest = useCallback(async () => {
    if (!currentUser?.uid || !pendingRequestId) return;
    const friendTargetUid = profileData?.id || profileData?.uid || routeUserId;
    setFriendRequestLoading(true);
    try {
      const { getUserService } = await import('../../services/userService.js');
      await getUserService().declineFriendRequest(pendingRequestId, currentUser.uid);
      setFriendshipStatus('none');
      setPendingRequestId(null);
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed', {
        detail: { targetUid: friendTargetUid, action: 'declined', requestId: pendingRequestId },
      }));
      toast.info('Friend request declined.');
    } catch (e) {
      toast.error(e?.message || 'Could not decline the friend request.');
    } finally {
      setFriendRequestLoading(false);
    }
  }, [currentUser?.uid, pendingRequestId, profileData?.id, profileData?.uid, routeUserId]);

  // Base profile: real data only, no mock fallbacks and no privacy decisions.
  // Privacy is applied once, from the capability engine, in `effectiveProfile`
  // below: components must not re-derive fail-open privacy flags. Identity and
  // counts come from the shared `deriveProfileIdentity` so this screen cannot
  // drift from the owner/preview screens.
  const baseProfile = useMemo(() => {
    if (!profileData) return null;
    const livePostCount = Array.isArray(posts)
      ? posts.filter((p) => !p?.isDeleted && p?.status !== 'scheduled').length
      : 0;
    const reconciledPostCount =
      typeof postsCountForTarget === 'number' && Number.isFinite(postsCountForTarget)
        ? Math.max(postsCountForTarget, livePostCount)
        : storePostsHasMore === false && posts
          ? livePostCount
          : typeof profileData.postCount === 'number' && Number.isFinite(profileData.postCount)
            ? profileData.postCount
            : null;

    const identity = deriveProfileIdentity(profileData, {
      handleCandidates: [profileData.username, profileData.handle],
      handleFallbacks: [profileData.displayName, profileData.email],
      handleFallback: null,
      displayCandidates: [profileData.displayName, profileData.name],
      displayFallback: null,
      followerCandidates: [profileData.followerCount, profileData.followersCount],
      followingCandidates: [profileData.followingCount],
      postCandidates: [reconciledPostCount, profileData.postCount],
      levelCandidates: [profileData.level],
      coinCandidates: [profileData.coins, profileData.coinBalance],
      userId,
    });
    const resolvedLiveLikes = unknownNumber(likesCountForTarget);
    const publicLikeCandidates = [
      resolvedLiveLikes,
      profileData.likesReceived,
      profileData.likesCount,
      profileData.metrics?.likesCount,
      profileData.metrics?.totalLikes,
    ]
      .map((candidate) => unknownNumber(candidate))
      .filter((n) => n !== null && Number.isInteger(n) && n >= 0);
    const resolvedLikes = publicLikeCandidates.length > 0
      ? (resolvedLiveLikes !== null ? resolvedLiveLikes : Math.max(...publicLikeCandidates))
      : null;
    const isExplicitCreator = Boolean(
      profileData.isCreator === true ||
      profileData.creatorStatus === 'approved' ||
      (typeof profileData.creatorTier === 'string' &&
        !['', 'standard', 'none', 'basic'].includes(profileData.creatorTier.toLowerCase()))
    );
    return {
      ...profileData,
      ...identity,
      isExplicitCreator,
      ...(typeof friendCountForTarget === 'number' ? { friendCount: friendCountForTarget } : {}),
      likesReceived: resolvedLikes,
      isPrivate: Boolean(profileData.isPrivate),
      isRestricted: Boolean(profileData.isRestricted),
      links: Array.isArray(profileData.links) ? profileData.links : [],
      pronouns: typeof profileData.pronouns === 'string' ? profileData.pronouns : '',
      profession: typeof profileData.profession === 'string' ? profileData.profession : '',
      education: typeof profileData.education === 'string' ? profileData.education : '',
      presence: profileData.presence || OFFLINE_PRESENCE,
      location: typeof profileData.location === 'string' ? profileData.location : (typeof profileData.city === 'string' ? profileData.city : ''),
      website: typeof profileData.website === 'string' ? profileData.website : (typeof profileData.link === 'string' ? profileData.link : ''),
    };
  }, [profileData, userId, posts, postsCountForTarget, likesCountForTarget, friendCountForTarget, storePostsHasMore]);

  const capabilities = useMemo(() => {
    return resolveCapabilities({
      viewer: currentUser,
      target: baseProfile,
      relationship: relationship || {
        isFollowing,
        friendshipStatus
      }
    });
  }, [currentUser, baseProfile, relationship, isFollowing, friendshipStatus]);

  // The single projection handed to the view layer. Economic status and every
  // gated section are masked here based on the capability engine's decision —
  // never recomputed by a component.
  const isOwner = Boolean(currentUser?.uid && (baseProfile?.uid === currentUser.uid || baseProfile?.id === currentUser.uid));
  const effectiveProfile = useMemo(
    () => projectProfileForViewer(baseProfile, capabilities, { isOwner }),
    [baseProfile, capabilities, isOwner]
  );

  // Reset default-tab tracking cleanly when switching routes
  const appliedDefaultTabFor = React.useRef(null);
  const loadedTaggedForRef = React.useRef(null);
  useEffect(() => {
    appliedDefaultTabFor.current = null;
    loadedTaggedForRef.current = null;
    setActiveTab('posts');
  }, [routeUserId]);

  useEffect(() => {
    const targetKey = effectiveProfile?.id || effectiveProfile?.uid;
    if (!targetKey || appliedDefaultTabFor.current === targetKey) return;
    const preferred = effectiveProfile?.defaultTab;
    if (preferred && PROFILE_TABS.includes(preferred)) {
      setActiveTab(preferred);
    } else {
      setActiveTab('posts');
    }
    appliedDefaultTabFor.current = targetKey;
  }, [effectiveProfile?.id, effectiveProfile?.uid, effectiveProfile?.defaultTab]);

  // Lazy-load tagged posts only when the visitor selects the Tagged tab.
  useEffect(() => {
    if (activeTab !== 'tagged' || !isMatchingTarget || !targetUid || loading) return;
    if (capabilities?.canViewContent !== true || capabilities?.isBlocked) return;
    const taggedKey = `${targetUid}|${currentUserId || 'anon'}`;
    if (loadedTaggedForRef.current === taggedKey) return;
    loadedTaggedForRef.current = taggedKey;
    useProfileStore.getState().loadTaggedPosts(targetUid, { limit: 24, viewerId: currentUserId });
  }, [activeTab, isMatchingTarget, targetUid, loading, capabilities?.canViewContent, capabilities?.isBlocked, currentUserId]);

  const handleUnblock = useCallback(async () => {
    const targetUid = effectiveProfile?.id || effectiveProfile?.uid || userId;
    if (!currentUser?.uid || !targetUid) return;
    try {
      const userServiceModule = await import('../../services/userService.js');
      const svc = userServiceModule.getUserService();
      await svc.unblockUser(currentUser.uid, targetUid);
      toast.success('User unblocked');
      const updatedRel = await svc.getRelationshipState(currentUser.uid, targetUid);
      setRelationship(updatedRel);
      await loadPublicProfile({ current: true }, { refresh: true });
    } catch {
      toast.error('Could not unblock user');
    }
  }, [currentUser?.uid, effectiveProfile?.id, effectiveProfile?.uid, userId, loadPublicProfile]);

  // Handle profile sharing
  const handleShare = useCallback(async () => {
    try {
      const target = effectiveProfile || { id: userId, uid: userId, username: profileData?.username };
      const result = await shareProfile(target);
      if (result.copied) {
        toast.success('Profile link copied to clipboard!');
      }
    } catch {
      toast.error('Could not share profile');
    }
  }, [effectiveProfile, userId, profileData?.username]);

  // Clearer separation: TopAppBar displays plain "Profile" on visitor routes without avatar or visitor name.

  // Cross-component event listeners for TopAppBar & Header actions
  useEffect(() => {
    const handleQrEvent = () => setShowQrModal(true);
    const handleShareEvent = () => handleShare();
    const handleOptionsEvent = () => setShowOptionsMenu(true);
    window.addEventListener('arvdoul:open_qr_code', handleQrEvent);
    window.addEventListener('arvdoul:share_profile', handleShareEvent);
    window.addEventListener('arvdoul:open_profile_options', handleOptionsEvent);
    return () => {
      window.removeEventListener('arvdoul:open_qr_code', handleQrEvent);
      window.removeEventListener('arvdoul:share_profile', handleShareEvent);
      window.removeEventListener('arvdoul:open_profile_options', handleOptionsEvent);
    };
  }, [handleShare]);

  if ((loading || !isMatchingTarget) && !effectiveProfile && (!storeError || loading)) {
    return <ProfileSkeleton isDark={isDark} />;
  }

  // The six-second content fallback must never release a signed-in visitor
  // profile while its block/privacy relationship read is still pending.
  if (!loading && baseProfile && !isOwner && currentUserId && !relationshipResolved && !relationshipError) {
    return (
      <div role="status" aria-label="Verifying profile access">
        <ProfileSkeleton isDark={isDark} />
      </div>
    );
  }

  if (!loading && relationshipError) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4 text-arv-ink">
        <div className={cn(
          "max-w-md w-full p-8 rounded-2xl border text-center space-y-4 shadow-xl",
          stateCardClass
        )}>
          <div className="w-16 h-16 mx-auto rounded-full bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] flex items-center justify-center">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h2 className="font-display text-xl font-bold">Profile Access Could Not Be Verified</h2>
          <p className="text-sm text-arv-ink-secondary">
            Arvdoul could not verify the relationship and safety settings for this profile. Its contents and actions are withheld until that check succeeds.
          </p>
          <button
            type="button"
            onClick={handleRefreshPublicProfile}
            className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm text-onmedia bg-arvdoul-gradient hover:opacity-90 shadow-md transition-opacity inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Retry verification</span>
          </button>
        </div>
      </div>
    );
  }

  if (capabilities?.isBlocking) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4 text-arv-ink">
        <div className={cn(
          "max-w-md w-full p-8 rounded-2xl border text-center space-y-4 shadow-xl",
          stateCardClass
        )}>
          <div className="w-16 h-16 mx-auto rounded-full bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] flex items-center justify-center">
            <UserX className="w-8 h-8" />
          </div>
          <h2 className="font-display text-xl font-bold">You have blocked this profile</h2>
          <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
            You cannot view content or interact with {effectiveProfile?.username ? `@${effectiveProfile.username}` : 'this citizen'} while they are blocked.
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <button
              type="button"
              onClick={handleSafeBack}
              className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm bg-arv-surface-secondary dark:bg-arv-surface-inset hover:opacity-90 transition-opacity cursor-pointer"
            >
              Go Back
            </button>
            <button
              type="button"
              onClick={handleUnblock}
              className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm text-onmedia bg-[var(--arv-error)] hover:bg-[var(--arv-error)] shadow-md transition-opacity cursor-pointer"
            >
              Unblock Profile
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (capabilities?.isBlockedBy) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4 text-arv-ink">
        <div className={cn(
          "max-w-md w-full p-8 rounded-2xl border text-center space-y-4 shadow-xl",
          stateCardClass
        )}>
          <div className="w-16 h-16 mx-auto rounded-full bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_10%,transparent)] text-arv-ink-secondary flex items-center justify-center">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h2 className="font-display text-xl font-bold">Profile Unavailable</h2>
          <p className="text-sm text-arv-ink-secondary">
            This account is currently unavailable or restricted.
          </p>
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!loading && (!effectiveProfile || (storeError && !profileData?.username))) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4 text-arv-ink">
        <div className={cn(
          "max-w-md w-full p-8 rounded-2xl border text-center space-y-4 shadow-xl",
          stateCardClass
        )}>
          <div className="w-16 h-16 mx-auto rounded-full bg-arvdoul-purple/10 text-arvdoul-purple flex items-center justify-center">
            {storeError ? <ShieldAlert className="w-8 h-8" /> : <UserX className="w-8 h-8" />}
          </div>
          <h2 className="font-display text-xl font-bold">
            {storeError ? 'Could Not Load Profile' : 'Creator Profile Not Found'}
          </h2>
          <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">
            {storeError || 'This account may have been renamed, removed, or is not yet available on Arvdoul.'}
          </p>
          <div className="pt-2 flex justify-center gap-3">
            <button
              type="button"
              onClick={handleSafeBack}
              className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm bg-arv-surface-secondary dark:bg-arv-surface-inset hover:opacity-90 transition-opacity cursor-pointer"
            >
              Go Back
            </button>
            {storeError ? (
              <button
                type="button"
                onClick={handleRefreshPublicProfile}
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm text-onmedia bg-arvdoul-gradient hover:opacity-90 shadow-md transition-opacity inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Retry</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/')}
                className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm text-onmedia bg-arvdoul-gradient hover:opacity-90 shadow-md transition-opacity cursor-pointer"
              >
                Discover Creators
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!loading && capabilities?.canViewProfile === false) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4 text-arv-ink">
        <div className={cn(
          "max-w-md w-full p-8 rounded-2xl border text-center space-y-4 shadow-xl",
          stateCardClass
        )}>
          <div className="w-16 h-16 mx-auto rounded-full bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_10%,transparent)] text-arv-ink-secondary flex items-center justify-center">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h2 className="font-display text-xl font-bold">Profile Unavailable</h2>
          <p className="text-sm text-arv-ink-secondary">
            This account is currently unavailable or restricted.
          </p>
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              Back to Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!effectiveProfile) {
    return <ProfileSkeleton isDark={isDark} />;
  }

  return (
    <ErrorBoundary>
      <div className="w-full overflow-x-clip pb-[calc(5rem+env(safe-area-inset-bottom,0px))] text-arv-ink transition-colors duration-200 selection:bg-[color-mix(in_srgb,var(--arv-surface-selected)_25%,transparent)]">
        {/* Inline load failure banner */}
        {storeError && (
          <div className="w-full max-w-[1160px] mx-auto px-1 sm:px-2 pt-2">
            <div className={cn(
              "flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl border text-xs font-semibold",
              "bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]"
            )}>
              <span className="truncate">{storeError}</span>
              <button
                type="button"
                onClick={handleRefreshPublicProfile}
                className={cn(
                  "min-h-[40px] px-3.5 py-1.5 rounded-xl font-bold transition-colors shrink-0 inline-flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  "bg-arv-surface-raised text-[var(--arv-error)] hover:bg-[var(--arv-surface-hover)] border border-[var(--arv-error)] dark:border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] dark:text-[var(--arv-error)]"
                )}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        )}

        {/* Master Container — Visitor Social Proof & Content-First Discovery */}
        <div className="w-full max-w-[1040px] mx-auto px-3 sm:px-5 lg:px-7 pt-2 pb-4 sm:pt-3 sm:pb-6 space-y-5 sm:space-y-6">
          {/* 1. Master Identity Header */}
          <ProfileHeroSection
            profile={effectiveProfile}
            isOwner={false}
            level={effectiveProfile.level}
            theme={theme}
            onBack={handleSafeBack}
            onRefresh={handleRefreshPublicProfile}
            isRefreshing={localLoading}
            onOpenMessages={() => {
              if (capabilities && capabilities.canMessage === false) {
                toast.error('This citizen does not accept direct messages based on their privacy settings.');
                return;
              }
              navigate(`/messages/new?to=${effectiveProfile.id || effectiveProfile.uid}`);
            }}
            onOpenVerificationModal={() => setShowVerificationModal(true)}
            onOpenQrCode={() => setShowQrModal(true)}
            onOpenOptions={() => setShowOptionsMenu(true)}
            onAvatarClick={() => setShowQrModal(true)}
            onShare={handleShare}
            onFollowToggle={handleFollowToggle}
            isFollowing={isFollowing}
            isFollower={isFollower}
            requestStatus={requestStatus}
            followLoading={followLoading}
            friendshipStatus={friendshipStatus}
            friendRequestLoading={friendRequestLoading}
            onFriendRequestToggle={handleFriendRequestToggle}
            onCancelFriendRequest={handleCancelFriendRequest}
            onDeclineFriendRequest={handleDeclineFriendRequest}
            onOpenTipModal={() => setShowTipModal(true)}
            capabilities={capabilities}
            vibes={storiesForTarget}
            vibesLoading={storeStoriesLoading}
            onOpenVibes={() => {
              const targetProfileUid = effectiveProfile?.id || effectiveProfile?.uid || routeUserId;
              if (targetProfileUid) {
                navigate(`/stories?user=${encodeURIComponent(targetProfileUid)}`);
              }
            }}
          />

          {/* 2. Social Context Bar (Mutual Friends, Shared Communities, Follows You) */}
          <ProfileMutualFriends
            mutualFriends={mutualFriends}
            mutualFriendsResolved={mutualFriendsResolved}
            mutualFriendsTotal={mutualFriendsTotal}
            mutualFriendsTruncated={mutualFriendsTruncated}
            sharedCommunities={capabilities?.canViewCommunities ? sharedCommunities : []}
            relationship={relationship}
            isFollowing={isFollowing}
            targetName={pickDisplayName([effectiveProfile?.displayName, effectiveProfile?.name], { fallback: null }) || ((effectiveProfile?.id || effectiveProfile?.uid || userId) ? `user ${String(effectiveProfile?.id || effectiveProfile?.uid || userId).slice(0, 6)}` : 'this user')}
            theme={theme}
            capabilities={capabilities}
            // The mutual-friends card is a summary, and `ProfileSocialContext`
            // invokes the handler with no argument — route to the full friends list.
            onFriendPress={() => navigate(`/profile/${effectiveProfile?.id || effectiveProfile?.uid || userId}/friends`)}
            onCommunityPress={(community) => {
              const targetCommId = community?.id || community?.communityId;
              if (targetCommId) navigate(`/community/${targetCommId}`);
            }}
          />

          {/* 3. Public Civic Ledger Summary */}
          <ProfileMetricsGrid
            theme={theme}
            profile={effectiveProfile}
            analytics={null}
            capabilities={capabilities}
            showCoins={false}
            onMetricIntent={(key) => {
              if (key === 'followers' || key === 'following' || key === 'friends') {
                prefetchRoute('/connections');
              }
            }}
            onMetricPress={(key) => {
              const targetId = effectiveProfile?.id || effectiveProfile?.uid || userId;
              if (key === 'followers') navigate(`/profile/${targetId}/followers`);
              else if (key === 'following') navigate(`/profile/${targetId}/following`);
              else if (key === 'friends') navigate(`/profile/${targetId}/friends`);
              else if (key === 'coins') setShowTipModal(true);
              else if (key === 'posts') setActiveTab('posts');
            }}
          />

          {!capabilities.canViewContent ? (
            /* Restricted / Private Account Access Gate */
            (() => {
              const gateRawLevel =
                effectiveProfile?.level != null && Number.isFinite(Number(effectiveProfile.level))
                  ? Number(effectiveProfile.level)
                  : null;
              const canFollowPrivateTarget = Boolean(
                resolveCreatorFlag(effectiveProfile || {}, {}, gateRawLevel) ||
                (gateRawLevel !== null && gateRawLevel >= LEVEL_GATES.publicFollowers)
              );

              return (
                <div className={cn(
                  "rounded-[24px] p-8 sm:p-12 text-center border space-y-4 my-2",
                  blurEnabled && "backdrop-blur",
                  "bg-arv-surface-raised border-arv-line shadow-sm",
                  blurEnabled && "backdrop-blur"
                )}>
                  <div className="w-14 h-14 mx-auto rounded-full bg-arvdoul-purple/10 text-arvdoul-purple flex items-center justify-center">
                    <Lock className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="font-display text-lg font-bold text-arv-ink">This Account is Private</h3>
                    <p className="text-sm text-arv-ink-secondary max-w-md mx-auto">
                      {canFollowPrivateTarget
                        ? `Follow ${effectiveProfile?.username ? `@${effectiveProfile.username}` : (effectiveProfile?.displayName || 'this citizen')} to view their media gallery, highlights, and activity feed.`
                        : `Send a friend request to ${effectiveProfile?.username ? `@${effectiveProfile.username}` : (effectiveProfile?.displayName || 'this citizen')} to view their media gallery, highlights, and activity feed.`}
                    </p>
                  </div>
                  <div className="pt-2 flex justify-center">
                    {canFollowPrivateTarget ? (
                      <button
                        type="button"
                        disabled={followLoading}
                        onClick={handleFollowToggle}
                        className="min-h-[44px] px-6 py-2.5 rounded-xl font-bold text-sm text-onmedia bg-arvdoul-gradient hover:brightness-110 shadow-md transition-all inline-flex items-center gap-2 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      >
                        <UserPlus className="w-4 h-4" />
                        <span>{requestStatus === 'pending' ? 'Requested' : 'Follow to View'}</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          disabled={friendRequestLoading || friendshipStatus === 'friends'}
                          onClick={friendshipStatus === 'pending' ? handleCancelFriendRequest : handleFriendRequestToggle}
                          className="min-h-[44px] px-6 py-2.5 rounded-xl font-bold text-sm text-onmedia bg-arvdoul-gradient hover:brightness-110 shadow-md transition-all inline-flex items-center gap-2 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          <UserPlus className="w-4 h-4" />
                          <span>
                            {friendshipStatus === 'received'
                              ? 'Accept Friend Request'
                              : friendshipStatus === 'pending'
                                ? 'Cancel Request'
                                : friendshipStatus === 'friends'
                                  ? 'Friends'
                                  : 'Add friend'}
                          </span>
                        </button>
                        {friendshipStatus === 'received' && (
                          <button
                            type="button"
                            disabled={friendRequestLoading}
                            onClick={handleDeclineFriendRequest}
                            className={cn(
                              "min-h-[44px] px-5 py-2.5 rounded-xl border font-bold text-sm transition-colors cursor-pointer disabled:opacity-60",
                              "bg-arv-surface-inset hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink"
                            )}
                          >
                            Decline
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()
          ) : (
            <>
              {/* 4. Content-First Showcase: Vibes Highlights & Featured Creations */}
              <ProfileHighlightsSection
                highlights={highlightsForTarget}
                userId={targetUid}
                isOwner={false}
                managedByParent={true}
                theme={theme}
              />

              <ProfileFeaturedSection
                profile={effectiveProfile}
                posts={posts}
                theme={theme}
                isOwner={false}
                onPostClick={(post) => navigate(`/post/${post.id}`)}
                onViewAll={() => setActiveTab('posts')}
              />

              {/* 5. Sticky Underline Tabs Bar + Pinned & Media Feed Grid */}
              <div className="sticky top-0 z-30">
                <ProfileTabsBar
                  activeTab={activeTab}
                  onTabChange={setActiveTab}
                  viewMode={viewMode}
                  onViewModeChange={handleViewModeChange}
                  isOwner={false}
                  theme={theme}
                  counts={(() => {
                    const list = (posts || []).filter(
                      (p) => p && typeof p === 'object' && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled'
                    );
                    const pagesComplete = storePostsHasMore !== true;
                    const typeOf = (p) => String(p.type || '').toLowerCase();
                    const vibePosts = list.filter((p) => {
                      const t = typeOf(p);
                      return t === 'story' || t === 'vibe' || p.isStory === true || p.isVibe === true;
                    });
                    const mergedVibeIds = new Set([
                      ...((storiesForTarget || []).map((s) => s?.id).filter(Boolean)),
                      ...vibePosts.map((p) => p?.id).filter(Boolean),
                    ]);
                    const derivedPosts = list.filter((p) => {
                      const t = typeOf(p);
                      return t !== 'audio' && t !== 'track' && t !== 'story' && t !== 'vibe' && p.isStory !== true && p.isVibe !== true;
                    }).length;
                    // A 12-post page is not the profile total. Use the server
                    // aggregate, else omit the count until paging completes.
                    const authoritativePosts = Number(effectiveProfile?.postCount);
                    const postsCount = Number.isSafeInteger(authoritativePosts) && authoritativePosts >= derivedPosts
                      ? authoritativePosts
                      : (pagesComplete ? derivedPosts : undefined);
                    return {
                      posts: postsCount,
                      videos: pagesComplete ? list.filter((p) => {
                        const t = typeOf(p);
                        return (
                          t === 'video' ||
                          t === 'reel' ||
                          t === 'spark' ||
                          Boolean(p.videoURL || p.videoUrl || p.mediaType === 'video') ||
                          (Array.isArray(p.media) && p.media.some((m) => m?.type === 'video'))
                        );
                      }).length : undefined,
                      reels: pagesComplete ? list.filter((p) => {
                        const t = typeOf(p);
                        return (
                          t === 'reel' ||
                          t === 'spark' ||
                          p.isReel === true ||
                          p.isSpark === true ||
                          (t === 'video' && (p.aspectRatio === '9:16' || p.isVertical))
                        );
                      }).length : undefined,
                      photos: pagesComplete ? list.filter((p) => {
                        const t = typeOf(p);
                        if (t === 'story' || t === 'vibe' || p.isStory === true || p.isVibe === true) return false;
                        const isVidOrAudio =
                          t === 'video' ||
                          t === 'reel' ||
                          t === 'spark' ||
                          t === 'audio' ||
                          t === 'track' ||
                          t === 'music' ||
                          Boolean(
                            p.videoURL ||
                            p.videoUrl ||
                            p.audioURL ||
                            p.audioUrl ||
                            p.soundUrl ||
                            p.mediaType === 'video' ||
                            p.mediaType === 'audio'
                          );
                        if (isVidOrAudio) return false;
                        return (
                          t === 'image' ||
                          t === 'photo' ||
                          t === 'gallery' ||
                          Boolean(
                            p.mediaURL ||
                            p.thumbnailUrl ||
                            p.mediaUrl ||
                            p.imageUrl ||
                            p.photoURL ||
                            p.coverImage ||
                            p.image ||
                            (Array.isArray(p.media) && p.media.length > 0)
                          )
                        );
                      }).length : undefined,
                      stories: Math.max(mergedVibeIds.size, (storiesForTarget || []).length),
                      audio: pagesComplete ? list.filter((p) => {
                        const t = typeOf(p);
                        return t === 'audio' || t === 'track' || t === 'music' || Boolean(p.audioURL || p.audioUrl || p.soundUrl || p.waveform || p.bpm || p.genre);
                      }).length : undefined,
                      saved: 0,
                      tagged: (() => {
                        const seenTagged = new Set();
                        const targetHandle = effectiveProfile?.username
                          ? String(effectiveProfile.username).replace(/^@/, '').toLowerCase()
                          : '';
                        let taggedTotal = 0;
                        [...list, ...(taggedPostsForTarget || [])].forEach((p) => {
                          if (!p || p.isDeleted === true || p.status === 'deleted' || p.status === 'scheduled') return;
                          if (p.id && seenTagged.has(p.id)) return;
                          if (p.id) seenTagged.add(p.id);
                          const taggedUsersList = Array.isArray(p.taggedUsers) ? p.taggedUsers : [];
                          const mentionsList = Array.isArray(p.mentions)
                            ? p.mentions.map((m) => String(m || '').replace(/^@/, '').toLowerCase())
                            : [];
                          const tagsList = Array.isArray(p.tags)
                            ? p.tags.map((t) => String(t || '').replace(/^@/, '').toLowerCase())
                            : [];
                          const isDirectTag = Boolean(targetUid && taggedUsersList.some((entry) => {
                            const eid = typeof entry === 'object' ? (entry?.uid || entry?.id || entry?.userId) : entry;
                            return eid === targetUid;
                          }));
                          const isHandleTag = Boolean(targetHandle && (
                            taggedUsersList.includes(targetHandle) ||
                            mentionsList.includes(targetHandle) ||
                            tagsList.includes(targetHandle)
                          ));
                          if (isDirectTag || isHandleTag || p.type === 'tagged') taggedTotal += 1;
                        });
                        return taggedTotal;
                      })(),
                    };
                  })()}
                />
              </div>

              {activeTab === 'posts' && (
                <ProfilePinnedPosts
                  posts={posts}
                  profileId={targetUid}
                  isOwner={false}
                  theme={theme}
                  onPostClick={(post) => navigate(`/post/${post.id}`)}
                  onViewAll={() => setActiveTab('posts')}
                />
              )}

              {storePostsError && posts.length === 0 ? (
                <div className={cn(
                  "rounded-[24px] p-6 border text-center space-y-3",
                  "bg-arv-surface-raised border-arv-line"
                )}>
                  <p className="text-sm font-semibold">We couldn&apos;t load posts for this profile.</p>
                  <button
                    type="button"
                    onClick={() => reloadTargetPosts(targetUid, { limit: 12, force: true })}
                    className="min-h-[44px] px-5 py-2 rounded-xl font-semibold text-sm text-onmedia bg-arvdoul-gradient inline-flex items-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Retry posts</span>
                  </button>
                </div>
              ) : (
                <ProfileFeedGrid
                  posts={posts}
                  taggedPosts={taggedPostsForTarget}
                  stories={storiesForTarget}
                  activeTab={activeTab}
                  viewMode={viewMode}
                  loading={storePostsLoading || (activeTab === 'stories' && storeStoriesLoading) || (activeTab === 'tagged' && storeTaggedLoading)}
                  theme={theme}
                  profile={effectiveProfile}
                  onPostClick={(post) => navigate(`/post/${post.id}`)}
                  onOpenTipModal={() => setShowTipModal(true)}
                  hasMore={Boolean(storePostsCursor && storePostsHasMore)}
                  loadingMore={storePostsLoading}
                  onLoadMore={handleLoadMorePosts}
                />
              )}

              {/* 6. Civic Standing & Patronage Ledger */}
              {(() => {
                const canTipTarget = Boolean(currentUserId && !isOwner && capabilities?.canTip === true);
                const canSeeEconomy = Boolean(capabilities?.canViewEconomicStatus === true);
                const showPatronageCard = canSeeEconomy || canTipTarget;
                const hasStandingCard = Boolean(
                  capabilities?.canViewActivity === true &&
                  (effectiveProfile?.level != null ||
                    effectiveProfile?.reputation != null ||
                    effectiveProfile?.activeStreak != null)
                );
                if (!hasStandingCard && !showPatronageCard) return null;
                return (
                  <div className="grid grid-cols-1 gap-4 sm:gap-5 lg:grid-cols-12 items-stretch pt-2">
                    {hasStandingCard && (
                      <div className={cn("min-w-0", showPatronageCard ? "lg:col-span-7" : "lg:col-span-12")}>
                        <ProfileProgression
                          level={effectiveProfile?.level}
                          experience={effectiveProfile?.experience}
                          streak={effectiveProfile?.activeStreak}
                          reputation={effectiveProfile?.reputation}
                          showLevel={effectiveProfile?.showLevel !== false}
                          showReputation={effectiveProfile?.showReputation !== false}
                          showStreak={effectiveProfile?.showStreak !== false}
                          isOwner={false}
                          theme={theme}
                          className="h-full"
                        />
                      </div>
                    )}

                    {showPatronageCard && (
                      <div className={cn("min-w-0", hasStandingCard ? "lg:col-span-5" : "lg:col-span-12")}>
                        <div
                          className={cn(
                            "h-full rounded-[24px] border px-4 py-4 sm:px-5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 transition-colors",
                            blurEnabled && "backdrop-blur",
                            "bg-arv-surface-raised border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] text-arv-ink shadow-xs"
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] text-[var(--arv-warning)] flex items-center justify-center shrink-0">
                              <Coins className="w-4 h-4" aria-hidden="true" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--arv-warning)] dark:text-[var(--arv-warning)] truncate">
                                Arvdoul Patronage
                              </p>
                              {canSeeEconomy && effectiveProfile?.coins != null ? (
                                <p className="text-sm font-bold tabular-nums truncate">
                                  {Number(effectiveProfile.coins).toLocaleString()} <span className="font-normal text-xs opacity-75">Coins</span>
                                </p>
                              ) : (
                                <p className="text-xs leading-snug line-clamp-2 text-arv-ink-secondary">
                                  {effectiveProfile?.tipMessage || 'Send Arvdoul Coins to support this citizen'}
                                </p>
                              )}
                            </div>
                          </div>

                          {canTipTarget && (
                            <button
                              type="button"
                              onClick={() => setShowTipModal(true)}
                              className={cn(
                                "min-h-[44px] px-4 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                                "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] text-[var(--arv-warning)] hover:bg-[color-mix(in_srgb,var(--arv-warning)_25%,transparent)] dark:text-[var(--arv-warning)]"
                              )}
                            >
                              <Gift className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Send Coins</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </div>

        {/* Tip / Gift Modal */}
        {showTipModal && (
          <Suspense fallback={null}>
            <ProfileTipModal
              isOpen={showTipModal}
              onClose={() => setShowTipModal(false)}
              recipient={effectiveProfile}
              currentUser={currentUser}
              onTipSuccess={() => {
                setShowTipModal(false);
              }}
            />
          </Suspense>
        )}

        {/* QR Code Modal */}
        {showQrModal && (
          <Suspense fallback={null}>
            <ProfileQRCodeModal
              isOpen={showQrModal}
              onClose={() => setShowQrModal(false)}
              profile={effectiveProfile}
              theme={theme}
            />
          </Suspense>
        )}

        {/* QR Scanner Modal */}
        {showScannerModal && (
          <Suspense fallback={null}>
            <ProfileQRScannerModal
              isOpen={showScannerModal}
              onClose={() => setShowScannerModal(false)}
              theme={theme}
            />
          </Suspense>
        )}

        {/* Options Menu */}
        {showOptionsMenu && (
          <Suspense fallback={null}>
            <ProfileOptionsMenu
              profile={effectiveProfile}
              isOwner={false}
              theme={theme}
              capabilities={capabilities}
              friendshipStatus={friendshipStatus}
              friendRequestLoading={friendRequestLoading}
              onFriendRequestToggle={handleFriendRequestToggle}
              onCancelFriendRequest={handleCancelFriendRequest}
              onDeclineFriendRequest={handleDeclineFriendRequest}
              onRemoveFriend={handleRemoveFriend}
              onOpenTipModal={() => setShowTipModal(true)}
              onRelationshipChange={({ type, value }) => {
                setRelationship((prev) => ({
                  ...(prev || {}),
                  ...(type === 'block'
                    ? {
                        isBlocking: value,
                        ...(value
                          ? {
                              isBlocked: true,
                              isFollowing: false,
                              isFollower: false,
                              isMutualFriend: false,
                              requestStatus: null,
                            }
                          : { isBlocked: Boolean(prev?.isBlockedBy) }),
                      }
                    : type === 'mute'
                      ? { isMuted: value }
                      : { isRestricted: value }),
                }));
                if (type === 'block' && value === true) {
                  setFriendshipStatus('none');
                  setPendingRequestId(null);
                  const blockedTargetUid = effectiveProfile?.id || effectiveProfile?.uid || routeUserId;
                  useProfileStore.setState((s) => {
                    if (s.followStatusTargetId === blockedTargetUid || (s.profile?.uid || s.profile?.id) === blockedTargetUid) {
                      s.followStatus = { isFollowing: false, isFollower: false, isMutualFriend: false, requestStatus: null };
                    }
                  });
                }
                if (type === 'block' && value === false) {
                  loadPublicProfile();
                }
              }}
              onClose={() => setShowOptionsMenu(false)}
            />
          </Suspense>
        )}

        {/* Verification Details Modal */}
        {showVerificationModal && (
          <Suspense fallback={null}>
            <ProfileVerificationModal
              isOpen={showVerificationModal}
              onClose={() => setShowVerificationModal(false)}
              isVerified={effectiveProfile.isVerified}
              profile={effectiveProfile}
              isOwner={false}
              theme={theme}
            />
          </Suspense>
        )}
      </div>
    </ErrorBoundary>
  );
}
