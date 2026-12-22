// src/screens/NewConversationScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import messagingService from '../services/messagesService';
import userService from '../services/userService';
import { getSocialGraphService } from '../services/socialGraphService.js';
import useMessagingStore from '../store/messagingStore';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { getProfileUrl, getProfileHandle } from '../utils/shareUtils';
import { getSafeAvatarUrl } from '../utils/avatarUtils';
import { getLevelInfo } from '../shared/levelConfig.cjs';
import { useDebounce } from 'use-debounce';
import { toast } from 'sonner';
import {
  X,
  Search,
  UserPlus,
  Loader2,
  ArrowLeft,
  Camera,
  Users,
  MessageCircle,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Sparkles,
} from 'lucide-react';
import storageService from '../services/storageService';
import ErrorState from '../design-system/ErrorState.jsx';
import { LazyImage } from '../components/Shared/LazyImage';
import { pickDisplayName } from '../services/profileReadModel.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { readWarmConnections, readWarmConversations } from '../utils/localContentCache.js';
import { prefetchRoute } from '../utils/routePrefetcher.js';
import {
  isSupportedImageFile,
  normalizeImageFile,
  getFileExtensionForMime,
  extractUploadedUrl,
} from '../utils/imageUploadUtils.js';

function normalizeContact(u, selfUid, source = 'contact') {
  if (!u || typeof u !== 'object') return null;
  const uid = u.uid || u.id || u.peerId;
  if (!uid || uid === selfUid) return null;
  const displayName = pickDisplayName([u.displayName, u.name, u.username], {
    fallback: `user ${String(uid).slice(0, 6)}`,
  });
  const username = u.username || u.handle || null;
  const rawXp = u.experience ?? u.xp;
  const derivedLevel = rawXp != null
    ? getLevelInfo(rawXp).level
    : (typeof u.peerLevel === 'number' && u.peerLevel > 0
      ? u.peerLevel
      : (typeof u.level === 'number' && u.level > 0 ? u.level : null));

  return {
    uid,
    id: uid,
    displayName,
    username,
    photoURL: getSafeAvatarUrl(u.photoURL || u.avatar, displayName, uid),
    isVerified: Boolean(u.isVerified || u.verified),
    level: derivedLevel && derivedLevel > 1 ? derivedLevel : null,
    isOnline: Boolean(u.activeDot || u.isOnline),
    source,
  };
}

const DirectorySkeleton = ({ isDark, count = 6 }) => (
  <div className="space-y-2 p-4" aria-label="Loading contacts">
    {Array.from({ length: count }).map((_, idx) => (
      <div
        key={idx}
        className={cn(
          'p-3 rounded-2xl border flex items-center gap-3 animate-pulse',
          isDark ? 'bg-[#090F2D]/70 border-white/[0.06]' : 'bg-white border-slate-200/80'
        )}
      >
        <div className={cn('w-11 h-11 rounded-full shrink-0', isDark ? 'bg-white/10' : 'bg-slate-200')} />
        <div className="flex-1 space-y-2 min-w-0">
          <div className={cn('h-3.5 w-36 rounded-full', isDark ? 'bg-white/10' : 'bg-slate-200')} />
          <div className={cn('h-2.5 w-24 rounded-full', isDark ? 'bg-white/[0.06]' : 'bg-slate-100')} />
        </div>
        <div className={cn('w-8 h-8 rounded-full shrink-0', isDark ? 'bg-white/[0.06]' : 'bg-slate-100')} />
      </div>
    ))}
  </div>
);

const NewConversationScreen = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { isDark } = useTheme();
  const { loadConversations } = useMessagingStore();
  const { hasTopAppBar } = useLayoutChrome();

  const sharePostId = searchParams.get('sharePost');
  const shareProfileId = searchParams.get('shareProfile') || searchParams.get('profile');
  const toUserId = searchParams.get('to') || searchParams.get('userId') || searchParams.get('uid');
  const initialMode = searchParams.get('mode') === 'group' ? 'group' : 'direct';

  const [mode, setMode] = useState(initialMode);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery] = useDebounce(searchQuery, 280);
  const [searchResults, setSearchResults] = useState([]);
  const [selectedUsers, setSelectedUsers] = useState([]);
  const [searching, setSearching] = useState(false);
  const [loading, setLoading] = useState(Boolean(toUserId));
  const [openingUserId, setOpeningUserId] = useState(null);
  const [focusedIndex, setFocusedIndex] = useState(-1);

  const warmSeed = useMemo(() => {
    const uid = user?.uid;
    if (!uid || toUserId) return { recents: [], friends: [] };
    const warmConvs = readWarmConversations(uid);
    const recents = Array.isArray(warmConvs?.conversations)
      ? warmConvs.conversations
          .filter((c) => !c.isAd && c.type === 'direct' && c.peerId && c.peerId !== uid)
          .slice(0, 8)
          .map((c) =>
            normalizeContact(
              {
                uid: c.peerId,
                displayName: c.name,
                photoURL: c.avatar || c.photoURL,
                verified: c.verified,
                peerLevel: c.peerLevel,
                activeDot: c.activeDot,
              },
              uid,
              'recent'
            )
          )
          .filter(Boolean)
      : [];

    const warmConns = readWarmConnections(uid, uid);
    const friends = Array.isArray(warmConns?.friends)
      ? warmConns.friends.map((u) => normalizeContact(u, uid, 'friend')).filter(Boolean)
      : [];

    return { recents, friends };
  }, [user?.uid, toUserId]);

function sanitizeDirectoryError(err, fallback = 'Could not load contacts.') {
  const msg = String(err?.message || err || '').trim();
  const lower = msg.toLowerCase();
  if (!msg) return fallback;
  if (lower.includes('client is offline') || lower.includes('failed to get document') || lower.includes('unavailable')) {
    return 'You appear to be offline. Check your connection and tap Retry.';
  }
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return 'Unable to access contacts right now. Please sign in again if this persists.';
  }
  if (lower.includes('requires an index') || lower.includes('failed-precondition')) {
    return 'Contacts are still syncing. Tap Retry in a moment.';
  }
  return msg;
}

  const recentContacts = warmSeed.recents;
  const [friends, setFriends] = useState(() => warmSeed.friends);
  const [suggestedContacts, setSuggestedContacts] = useState([]);
  const [presenceMap, setPresenceMap] = useState(() => new Map());
  const [loadingFriends, setLoadingFriends] = useState(
    () => warmSeed.friends.length === 0 && warmSeed.recents.length === 0
  );
  const [friendsError, setFriendsError] = useState(null);
  const [friendsNonce, setFriendsNonce] = useState(0);
  const [searchError, setSearchError] = useState(null);
  const [searchNonce, setSearchNonce] = useState(0);
  const [groupName, setGroupName] = useState('');
  const [groupPhoto, setGroupPhoto] = useState(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const photoInputRef = useRef(null);
  const searchInputRef = useRef(null);

  const deliverSharedPayloads = useCallback(
    async (conversationId) => {
      if (!conversationId) return;
      if (sharePostId) {
        try {
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          await messagingService.sendMessage(conversationId, {
            type: 'text',
            content: `Check out this post on ARVDOUL: ${origin}/post/${sharePostId}`,
          });
          toast.success('Post sent');
        } catch {
          toast.error('Conversation opened, but the post could not be sent');
        }
      }
      if (shareProfileId) {
        try {
          const targetProfile = await userService.getUserProfile(shareProfileId).catch(() => null);
          const targetHandle = getProfileHandle(targetProfile) || shareProfileId;
          await messagingService.sendMessage(conversationId, {
            type: 'text',
            content: `Check out @${targetHandle}'s profile on ARVDOUL: ${getProfileUrl(targetProfile || shareProfileId)}`,
          });
          toast.success('Profile shared');
        } catch {
          toast.error('Conversation opened, but profile could not be sent');
        }
      }
    },
    [sharePostId, shareProfileId]
  );

  // Prefetch ChatScreen chunk immediately so opening any conversation never stalls on lazy bundle fetch.
  useEffect(() => {
    prefetchRoute('/messages/chat');
  }, []);

  const buildSeedConversation = useCallback(
    (conversationId, targetUid, peerInfo = null) => {
      if (!conversationId || !user?.uid || !targetUid) return null;
      return {
        id: conversationId,
        type: 'direct',
        participants: [user.uid, targetUid].sort(),
        isActive: true,
        participantDetails: {
          [targetUid]: {
            uid: targetUid,
            displayName: peerInfo?.displayName || peerInfo?.name || peerInfo?.username || undefined,
            username: peerInfo?.username || undefined,
            photoURL: peerInfo?.photoURL || peerInfo?.avatar || undefined,
            isVerified: Boolean(peerInfo?.isVerified || peerInfo?.verified),
          },
        },
      };
    },
    [user?.uid]
  );

  // If a specific recipient UID was passed (e.g. from a user's profile "Message" button),
  // check known active threads for instant navigation or open directly without redundant profile awaits.
  useEffect(() => {
    if (!user?.uid || !toUserId) return;
    let cancelled = false;
    const directId = `direct_${[user.uid, toUserId].sort().join('_')}`;
    const storeConvs = useMessagingStore.getState()?.conversations || [];
    const warmConvs = readWarmConversations(user.uid)?.conversations || [];
    const knownConv = [...storeConvs, ...warmConvs].find(
      (c) => c && c.id === directId && c.isActive !== false
    );

    if (knownConv && !sharePostId && !shareProfileId) {
      const seedConversation = buildSeedConversation(directId, toUserId, {
        displayName: knownConv.name,
        photoURL: knownConv.avatar || knownConv.photoURL,
        verified: knownConv.verified,
      });
      void messagingService.startDirectConversation(toUserId, user.uid).catch(logIgnored('NewConversation:start'));
      void loadConversations(user.uid, { force: true });
      navigate(`/messages/${directId}`, { replace: true, state: { seedConversation } });
      return undefined;
    }

    const openDirectChat = async () => {
      try {
        setLoading(true);
        const [result, peerProf] = await Promise.all([
          messagingService.startDirectConversation(toUserId, user.uid),
          userService.getUserProfile(toUserId, user.uid).catch(() => null),
        ]);
        if (cancelled) return;
        if (result.status === 'blocked') {
          toast.error('You cannot message this user.');
          setLoading(false);
          navigate('/messages', { replace: true });
          return;
        }
        if (result.status === 'request') {
          toast.info('Message request sent. You can chat once they accept.');
          navigate('/messages', { replace: true });
          return;
        }
        if (result.status === 'conversation' && result.conversationId) {
          const seedConversation = buildSeedConversation(result.conversationId, toUserId, peerProf);
          void deliverSharedPayloads(result.conversationId);
          void loadConversations(user.uid, { force: true });
          navigate(`/messages/${result.conversationId}`, {
            replace: true,
            state: { seedConversation },
          });
        } else {
          toast.error('Could not start conversation');
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          toast.error(sanitizeDirectoryError(err, 'Could not start conversation'));
          setLoading(false);
        }
      }
    };

    openDirectChat();
    return () => {
      cancelled = true;
    };
  }, [user?.uid, toUserId, sharePostId, shareProfileId, buildSeedConversation, deliverSharedPayloads, loadConversations, navigate]);

  // Load Friends + Following/Suggestions via socialGraphService/userService and hydrate live presence
  useEffect(() => {
    if (!user?.uid || toUserId) return;
    let cancelled = false;
    const warm = readWarmConnections(user.uid, user.uid);
    const hasWarmFriends = Array.isArray(warm?.friends) && warm.friends.length > 0;
    if (hasWarmFriends) {
      const normalizedWarm = warm.friends.map((u) => normalizeContact(u, user.uid, 'friend')).filter(Boolean);
      if (normalizedWarm.length > 0) {
        setFriends((prev) => (prev.length > 0 ? prev : normalizedWarm));
        setLoadingFriends(false);
      }
    }

    const loadDirectory = async () => {
      try {
        if (!hasWarmFriends && recentContacts.length === 0) setLoadingFriends(true);
        setFriendsError(null);

        const [friendsRes, followingRes, suggRes] = await Promise.allSettled([
          userService.getFriends(user.uid, { limit: 50 }),
          typeof userService.getFollowing === 'function'
            ? userService.getFollowing(user.uid, { viewerId: user.uid, limit: 30 })
            : Promise.resolve(null),
          typeof userService.getSuggestions === 'function'
            ? userService.getSuggestions(user.uid, 20)
            : Promise.resolve(null),
        ]);

        if (cancelled) return;

        const fResult = friendsRes.status === 'fulfilled' ? friendsRes.value : null;
        const normalizedFriends = fResult?.success
          ? (fResult.friends || []).map((u) => normalizeContact(u, user.uid, 'friend')).filter(Boolean)
          : [];
        if (fResult?.success) {
          setFriends(normalizedFriends);
        }

        const friendIds = new Set(
          ((fResult?.friends || []).map((u) => u?.uid || u?.id).filter(Boolean))
        );
        const folVal = followingRes.status === 'fulfilled' ? followingRes.value : null;
        const folList = Array.isArray(folVal?.following)
          ? folVal.following
          : (Array.isArray(folVal?.friends) ? folVal.friends : []);
        const sugVal = suggRes.status === 'fulfilled' ? suggRes.value : null;
        const sugList = Array.isArray(sugVal?.suggestions)
          ? sugVal.suggestions
          : (Array.isArray(sugVal) ? sugVal : []);

        const extraDedup = new Map();
        [...folList, ...sugList].forEach((u) => {
          const norm = normalizeContact(u, user.uid, 'suggested');
          if (norm && !friendIds.has(norm.uid) && !extraDedup.has(norm.uid)) {
            extraDedup.set(norm.uid, norm);
          }
        });
        const nextSuggested = Array.from(extraDedup.values()).slice(0, 24);
        setSuggestedContacts(nextSuggested);

        const anyDirectoryLoaded =
          Boolean(fResult?.success) ||
          folVal?.success === true ||
          sugVal?.success === true ||
          nextSuggested.length > 0 ||
          hasWarmFriends ||
          recentContacts.length > 0;

        if (!fResult?.success && !anyDirectoryLoaded) {
          const errRaw =
            fResult?.error ||
            (friendsRes.status === 'rejected' ? friendsRes.reason : null) ||
            (followingRes.status === 'rejected' ? followingRes.reason : null) ||
            (suggRes.status === 'rejected' ? suggRes.reason : null);
          setFriendsError(sanitizeDirectoryError(errRaw, 'Could not load your contacts.'));
        }

        // Batch hydrate presence for all loaded directory contacts
        const allIds = [
          ...new Set([
            ...recentContacts.map((c) => c.uid),
            ...(fResult?.friends || []).map((u) => u?.uid || u?.id).filter(Boolean),
            ...nextSuggested.map((c) => c.uid),
          ]),
        ].slice(0, 50);

        if (allIds.length > 0) {
          const pMap = await getSocialGraphService().getPresenceMap(allIds, { force: true }).catch(() => new Map());
          if (!cancelled && pMap instanceof Map) {
            setPresenceMap(pMap);
          }
        }
      } catch (error) {
        if (!cancelled && !hasWarmFriends && recentContacts.length === 0) {
          setFriendsError(sanitizeDirectoryError(error, 'Could not load your contacts.'));
        }
      } finally {
        if (!cancelled) setLoadingFriends(false);
      }
    };

    loadDirectory();
    return () => {
      cancelled = true;
    };
  }, [user?.uid, toUserId, friendsNonce, recentContacts]);

  // Debounced server-side user search
  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchError(null);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const search = async () => {
      try {
        setSearching(true);
        setSearchError(null);
        const result = await userService.searchUsers(trimmed, { limit: 25 });
        if (cancelled) return;
        if (result.success) {
          const selfUid = user?.uid;
          const normalized = (result.users || [])
            .map((u) => normalizeContact(u, selfUid, 'search'))
            .filter(Boolean);
          setSearchResults(normalized);
          const ids = normalized.map((u) => u.uid).slice(0, 25);
          if (ids.length > 0) {
            const pMap = await getSocialGraphService().getPresenceMap(ids).catch(() => null);
            if (!cancelled && pMap instanceof Map) {
              setPresenceMap((prev) => {
                const merged = new Map(prev);
                pMap.forEach((v, k) => merged.set(k, v));
                return merged;
              });
            }
          }
        } else {
          setSearchError(result.error || 'Search failed.');
          setSearchResults([]);
        }
      } catch (error) {
        if (!cancelled) {
          setSearchError(error?.message || 'Search failed.');
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    };

    search();
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, searchNonce, user?.uid]);

  const toggleUserSelection = useCallback((userToToggle) => {
    const targetId = userToToggle.uid || userToToggle.id;
    setSelectedUsers((prev) => {
      const exists = prev.some((u) => (u.uid || u.id) === targetId);
      if (exists) {
        return prev.filter((u) => (u.uid || u.id) !== targetId);
      }
      return [...prev, userToToggle];
    });
  }, []);

  const openDirectChatForUser = useCallback(
    async (targetUser) => {
      if (!user?.uid || !targetUser) return;
      const targetUid = targetUser.uid || targetUser.id;
      if (!targetUid || openingUserId) return;

      prefetchRoute('/messages/chat');
      const directId = `direct_${[user.uid, targetUid].sort().join('_')}`;
      const seedConversation = buildSeedConversation(directId, targetUid, targetUser);
      const storeConvs = useMessagingStore.getState()?.conversations || [];
      const warmConvs = readWarmConversations(user.uid)?.conversations || [];
      const knownConv = [...storeConvs, ...warmConvs].find(
        (c) => c && c.id === directId && c.isActive !== false
      );

      // Instant fast-path for already-active direct conversations (and when no share payload requires waiting)
      if (knownConv && !sharePostId && !shareProfileId) {
        void messagingService.startDirectConversation(targetUid, user.uid, {
          participantDetails: seedConversation?.participantDetails,
        }).catch(logIgnored('NewConversation:start'));
        void loadConversations(user.uid, { force: true });
        navigate(`/messages/${directId}`, { state: { seedConversation } });
        return;
      }

      setOpeningUserId(targetUid);
      try {
        const direct = await messagingService.startDirectConversation(targetUid, user.uid, {
          participantDetails: seedConversation?.participantDetails,
        });
        if (direct.status === 'blocked') {
          toast.error('You cannot message this user.');
          return;
        }
        if (direct.status === 'request') {
          toast.info('Message request sent. You can chat once they accept.');
          navigate('/messages');
          return;
        }
        if (direct.conversationId) {
          void deliverSharedPayloads(direct.conversationId);
          void loadConversations(user.uid, { force: true });
          navigate(`/messages/${direct.conversationId}`, { state: { seedConversation } });
        } else {
          toast.error('Could not start conversation');
        }
      } catch (err) {
        toast.error(sanitizeDirectoryError(err, 'Could not start conversation'));
      } finally {
        setOpeningUserId(null);
      }
    },
    [user?.uid, openingUserId, sharePostId, shareProfileId, buildSeedConversation, deliverSharedPayloads, loadConversations, navigate]
  );

  const handleGroupPhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isSupportedImageFile(file)) {
      toast.error('Please choose a supported image file');
      return;
    }
    const normalized = normalizeImageFile(file);
    const ext = getFileExtensionForMime(normalized.type, 'jpg');
    setUploadingPhoto(true);
    try {
      if (!user?.uid) throw new Error('You must be signed in to upload');
      const result = await storageService.uploadFile(
        normalized,
        `group-photos/${user.uid}/photo_${Date.now()}.${ext}`,
        { userId: user.uid, allowedTypes: 'IMAGES', maxSize: 10 * 1024 * 1024 }
      );
      const url = extractUploadedUrl(result);
      if (!url) throw new Error('Upload did not return a URL');
      setGroupPhoto(url);
    } catch {
      toast.error('Could not upload group photo');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleCreateConversation = async () => {
    if (selectedUsers.length === 0) {
      toast.error('Please select at least one person');
      return;
    }

    if (selectedUsers.length === 1) {
      await openDirectChatForUser(selectedUsers[0]);
      return;
    }

    try {
      setLoading(true);
      const participants = selectedUsers.map((u) => u.uid || u.id);
      const groupTitle =
        groupName.trim() ||
        `Group with ${selectedUsers
          .slice(0, 3)
          .map((u) => pickDisplayName([u.displayName, u.username], { fallback: 'Member' }))
          .join(', ')}${selectedUsers.length > 3 ? ` +${selectedUsers.length - 3}` : ''}`;

      const options = {
        type: 'group',
        name: groupTitle,
      };
      if (groupPhoto) options.photoURL = groupPhoto;

      let createdConvId = null;
      let createSucceeded = false;

      try {
        if (typeof messagingService.createGroupConversation === 'function') {
          const groupRes = await messagingService.createGroupConversation({
            name: groupTitle,
            photoURL: groupPhoto || null,
            memberIds: participants,
          });
          if (groupRes?.success && groupRes.conversationId) {
            createdConvId = groupRes.conversationId;
            createSucceeded = true;
            if (Array.isArray(groupRes.skippedInvitees) && groupRes.skippedInvitees.length > 0) {
              toast.info(
                `${groupRes.skippedInvitees.length} user(s) could not be added due to privacy or block settings`
              );
            }
          }
        }
      } catch (callableErr) {
        const normalizedCode = String(callableErr?.code || '').replace(/^functions\//, '');
        if (
          normalizedCode &&
          ['permission-denied', 'invalid-argument', 'failed-precondition', 'resource-exhausted'].includes(
            normalizedCode
          )
        ) {
          throw callableErr;
        }
      }

      if (!createSucceeded) {
        const result = await messagingService.createConversation(participants, options);
        if (result?.success && result.conversation?.id) {
          createdConvId = result.conversation.id;
          createSucceeded = true;
        }
      }

      if (createSucceeded && createdConvId) {
        await deliverSharedPayloads(createdConvId);
        void loadConversations(user.uid, { force: true });
        if (!sharePostId && !shareProfileId) toast.success('Group conversation created');
        const groupDetails = {};
        selectedUsers.forEach((u) => {
          const pid = u.uid || u.id;
          if (pid) {
            groupDetails[pid] = {
              uid: pid,
              displayName: u.displayName,
              username: u.username,
              photoURL: u.photoURL,
              isVerified: Boolean(u.isVerified),
            };
          }
        });
        navigate(`/messages/${createdConvId}`, {
          state: {
            seedConversation: {
              id: createdConvId,
              type: 'group',
              name: groupTitle,
              photoURL: groupPhoto || null,
              participants: [...new Set([user.uid, ...participants])],
              participantCount: [...new Set([user.uid, ...participants])].length,
              participantDetails: groupDetails,
              isActive: true,
            },
          },
        });
      } else {
        toast.error('Failed to create group conversation');
      }
    } catch (error) {
      toast.error(sanitizeDirectoryError(error, 'Error creating conversation'));
      __log.error('Creation error:', error);
    } finally {
      setLoading(false);
    }
  };

  // Deduplicated directory + instant local filtering while user types
  const { recentsFiltered, friendsFiltered, suggestedFiltered, mergedSearchList, flatKeyboardList } =
    useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      const matchesLocal = (u) => {
        if (!q) return true;
        return (
          u.displayName?.toLowerCase().includes(q) ||
          u.username?.toLowerCase().includes(q)
        );
      };

      const seen = new Set();
      const dedupePush = (list) => {
        const out = [];
        for (const item of list) {
          if (!item?.uid || seen.has(item.uid)) continue;
          if (!matchesLocal(item)) continue;
          seen.add(item.uid);
          out.push(item);
        }
        return out;
      };

      if (q) {
        const localAll = [...recentContacts, ...friends, ...suggestedContacts];
        const mergedMap = new Map();
        localAll.forEach((u) => {
          if (matchesLocal(u) && !mergedMap.has(u.uid)) mergedMap.set(u.uid, u);
        });
        searchResults.forEach((u) => {
          if (!mergedMap.has(u.uid)) mergedMap.set(u.uid, u);
          else {
            const existing = mergedMap.get(u.uid);
            mergedMap.set(u.uid, { ...existing, ...u });
          }
        });
        const merged = Array.from(mergedMap.values());
        return {
          recentsFiltered: [],
          friendsFiltered: [],
          suggestedFiltered: [],
          mergedSearchList: merged,
          flatKeyboardList: merged,
        };
      }

      const rec = dedupePush(recentContacts);
      const fr = dedupePush(friends);
      const sug = dedupePush(suggestedContacts);
      return {
        recentsFiltered: rec,
        friendsFiltered: fr,
        suggestedFiltered: sug,
        mergedSearchList: [],
        flatKeyboardList: [...rec, ...fr, ...sug],
      };
    }, [searchQuery, recentContacts, friends, suggestedContacts, searchResults]);

  useEffect(() => {
    setFocusedIndex(-1);
  }, [searchQuery, mode]);

  const handleRowActivate = useCallback(
    (u) => {
      if (mode === 'group') {
        toggleUserSelection(u);
      } else {
        void openDirectChatForUser(u);
      }
    },
    [mode, toggleUserSelection, openDirectChatForUser]
  );

  const handleSearchKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (searchQuery) {
        e.preventDefault();
        setSearchQuery('');
      }
      return;
    }
    if (flatKeyboardList.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusedIndex((prev) => (prev + 1) % flatKeyboardList.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusedIndex((prev) => (prev <= 0 ? flatKeyboardList.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && focusedIndex >= 0 && flatKeyboardList[focusedIndex]) {
      e.preventDefault();
      handleRowActivate(flatKeyboardList[focusedIndex]);
    }
  };

  if (loading && toUserId) {
    return (
      <div
        className={cn(
          'min-h-screen flex flex-col items-center justify-center p-6 text-center',
          isDark ? 'bg-[#03071B] text-white' : 'bg-[#F6F8FC] text-slate-900'
        )}
      >
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center text-white mb-4 shadow-lg"
          style={{ background: BRAND_GRADIENT }}
        >
          <Loader2 className="w-7 h-7 animate-spin" aria-hidden="true" />
        </div>
        <h2 className="text-base font-bold">Opening conversation</h2>
        <p className={cn('text-xs mt-1', isDark ? 'text-slate-400' : 'text-slate-500')}>
          Preparing secure chat...
        </p>
      </div>
    );
  }

  const renderUserRow = (u, flatIdx) => {
    const uid = u.uid || u.id;
    const isSelected = selectedUsers.some((su) => (su.uid || su.id) === uid);
    const isOpening = openingUserId === uid;
    const isKeyboardFocused = focusedIndex === flatIdx;
    const isOnline = Boolean(presenceMap.get(uid)?.isOnline || u.isOnline);

    return (
      <button
        key={uid}
        type="button"
        disabled={Boolean(openingUserId)}
        onMouseEnter={() => prefetchRoute('/messages/chat')}
        onTouchStart={() => prefetchRoute('/messages/chat')}
        onClick={() => handleRowActivate(u)}
        className={cn(
          'w-full px-3.5 py-2.5 rounded-2xl border text-left transition-all flex items-center gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
          isSelected || isKeyboardFocused
            ? isDark
              ? 'bg-arvdoul-purple/15 border-arvdoul-purple/50'
              : 'bg-purple-50 border-purple-300'
            : isDark
              ? 'bg-[#090F2D]/85 border-white/[0.06] hover:border-arvdoul-purple/40 hover:bg-[#0E1740]'
              : 'bg-white border-slate-200/80 hover:border-purple-300 hover:bg-slate-50/80'
        )}
      >
        <div className="relative shrink-0">
          <LazyImage
            src={u.photoURL}
            alt={u.displayName}
            className={cn(
              'w-11 h-11 rounded-full object-cover transition-all',
              isSelected && 'ring-2 ring-arvdoul-purple ring-offset-2 ring-offset-transparent'
            )}
          />
          {isOnline && (
            <span
              className={cn(
                'absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 border-2',
                isDark ? 'border-[#090F2D]' : 'border-white'
              )}
              aria-label="Online"
            />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            <span
              className={cn(
                'text-sm font-semibold truncate',
                isDark ? 'text-white' : 'text-slate-900'
              )}
            >
              {u.displayName}
            </span>
            {u.isVerified && (
              <CheckCircle2 className="w-3.5 h-3.5 text-blue-500 shrink-0" aria-hidden="true" />
            )}
            {u.level && (
              <span className="text-[11px] font-semibold text-purple-400 tabular-nums shrink-0">
                · Lv.{u.level}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
            <p className={cn('text-xs truncate', isDark ? 'text-slate-400' : 'text-slate-500')}>
              @{u.username || uid.slice(0, 10)}
            </p>
            {isOnline && (
              <span className="text-[11px] font-medium text-emerald-500 dark:text-emerald-400 shrink-0">
                · Online
              </span>
            )}
          </div>
        </div>

        {mode === 'group' ? (
          <div
            className={cn(
              'w-6 h-6 rounded-full flex items-center justify-center shrink-0 border transition-all',
              isSelected
                ? 'border-transparent text-white shadow-sm'
                : isDark
                  ? 'border-white/20 bg-white/[0.04]'
                  : 'border-slate-300 bg-slate-50'
            )}
            style={isSelected ? { background: BRAND_GRADIENT } : undefined}
            aria-hidden="true"
          >
            {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
          </div>
        ) : isOpening ? (
          <Loader2 className="w-4 h-4 animate-spin text-purple-400 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight
            className={cn('w-4 h-4 shrink-0', isDark ? 'text-slate-500' : 'text-slate-400')}
            aria-hidden="true"
          />
        )}
      </button>
    );
  };

  let keyboardCounter = 0;

  return (
    <div
      className={cn(
        'flex flex-col flex-1 min-h-0 h-full overflow-hidden font-sans',
        isDark ? 'bg-[#03071B] text-white' : 'bg-[#F6F8FC] text-slate-900'
      )}
    >
      {/* Header (standalone mode) */}
      {!hasTopAppBar && (
        <header
          className={cn(
            'shrink-0 border-b px-4 py-3 flex items-center justify-between gap-3 backdrop-blur-xl',
            isDark ? 'bg-[#050B24]/95 border-white/[0.08]' : 'bg-white/95 border-slate-200/80'
          )}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              aria-label="Back to messages"
              onClick={() => navigate('/messages')}
              className={cn(
                'min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'hover:bg-white/10 text-slate-300' : 'hover:bg-slate-100 text-slate-700'
              )}
            >
              <ArrowLeft className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <h1 className="text-base font-bold tracking-tight truncate">
                {mode === 'group' ? 'New Group' : 'New Conversation'}
              </h1>
              <p className={cn('text-[11px] truncate', isDark ? 'text-slate-400' : 'text-slate-500')}>
                {mode === 'group'
                  ? selectedUsers.length > 0
                    ? `${selectedUsers.length} selected`
                    : 'Pick members for your group'
                  : 'Tap anyone to start messaging instantly'}
              </p>
            </div>
          </div>

          {mode === 'group' && (
            <button
              type="button"
              onClick={handleCreateConversation}
              disabled={selectedUsers.length < 2 || loading}
              className={cn(
                'min-h-[44px] px-4 rounded-xl text-xs font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                selectedUsers.length >= 2 && !loading
                  ? 'text-white hover:brightness-105 shadow-sm'
                  : isDark
                    ? 'bg-white/10 text-slate-500 cursor-not-allowed'
                    : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              )}
              style={selectedUsers.length >= 2 && !loading ? { background: BRAND_GRADIENT } : undefined}
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : 'Create'}
            </button>
          )}
        </header>
      )}

      {/* Mode Switcher + Search Controls */}
      <div
        className={cn(
          'shrink-0 border-b px-4 py-3 space-y-3',
          isDark ? 'bg-[#050B24]/75 border-white/[0.08]' : 'bg-white/90 border-slate-200/80'
        )}
      >
        <div
          role="tablist"
          aria-label="Conversation type"
          className={cn(
            'grid grid-cols-2 p-1 rounded-2xl border',
            isDark ? 'bg-[#090F2D] border-white/[0.08]' : 'bg-slate-100 border-slate-200/80'
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'direct'}
            onClick={() => setMode('direct')}
            className={cn(
              'min-h-[40px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
              mode === 'direct'
                ? 'text-white shadow-sm'
                : isDark
                  ? 'text-slate-400 hover:text-white'
                  : 'text-slate-600 hover:text-slate-900'
            )}
            style={mode === 'direct' ? { background: BRAND_GRADIENT } : undefined}
          >
            <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Direct Message</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'group'}
            onClick={() => setMode('group')}
            className={cn(
              'min-h-[40px] rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
              mode === 'group'
                ? 'text-white shadow-sm'
                : isDark
                  ? 'text-slate-400 hover:text-white'
                  : 'text-slate-600 hover:text-slate-900'
            )}
            style={mode === 'group' ? { background: BRAND_GRADIENT } : undefined}
          >
            <Users className="w-3.5 h-3.5" aria-hidden="true" />
            <span>New Group</span>
            {selectedUsers.length > 0 && (
              <span className="tabular-nums opacity-90">({selectedUsers.length})</span>
            )}
          </button>
        </div>

        {/* Search input */}
        <div
          className={cn(
            'flex items-center gap-2 px-3 min-h-[44px] rounded-2xl border transition-colors',
            isDark
              ? 'bg-[#090F2D] border-white/10 focus-within:border-arvdoul-purple/70'
              : 'bg-[#F6F8FC] border-slate-200/90 focus-within:border-arvdoul-purple/70'
          )}
        >
          <Search
            className={cn('w-4 h-4 shrink-0', isDark ? 'text-slate-400' : 'text-slate-400')}
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            aria-label="Search people by name or username"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search people by name or @username..."
            className={cn(
              'flex-1 bg-transparent text-sm focus:outline-none min-w-0',
              isDark ? 'text-white placeholder-slate-500' : 'text-slate-900 placeholder-slate-400'
            )}
          />
          {searching && <Loader2 className="w-4 h-4 animate-spin text-purple-400 shrink-0" aria-hidden="true" />}
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className={cn(
                'min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl transition-colors',
                isDark ? 'text-slate-400 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-200 hover:text-slate-900'
              )}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Selected chips strip & Group details in Group mode */}
      {mode === 'group' && (
        <div
          className={cn(
            'shrink-0 border-b px-4 py-3 space-y-3',
            isDark ? 'bg-[#050B24]/60 border-white/[0.08]' : 'bg-white border-slate-200/80'
          )}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              disabled={uploadingPhoto}
              aria-label="Set group photo"
              className={cn(
                'w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden border transition-colors',
                isDark ? 'bg-[#090F2D] border-white/10 hover:border-purple-500/40' : 'bg-slate-100 border-slate-200 hover:border-purple-400',
                uploadingPhoto && 'opacity-60 cursor-wait'
              )}
            >
              {uploadingPhoto ? (
                <Loader2 className="w-5 h-5 animate-spin text-purple-400" />
              ) : groupPhoto ? (
                <LazyImage src={groupPhoto} alt="Group" className="w-full h-full object-cover" />
              ) : (
                <Camera className={cn('w-5 h-5', isDark ? 'text-slate-400' : 'text-slate-500')} />
              )}
            </button>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleGroupPhotoSelect}
            />
            <input
              aria-label="Group name"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Group name (optional)"
              className={cn(
                'flex-1 min-h-[44px] px-3.5 rounded-2xl text-sm border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple',
                isDark
                  ? 'bg-[#090F2D] text-white border-white/10 placeholder-slate-500'
                  : 'bg-[#F6F8FC] text-slate-900 border-slate-200 placeholder-slate-400'
              )}
            />
          </div>

          {selectedUsers.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
              {selectedUsers.map((u) => {
                const targetId = u.uid || u.id;
                return (
                  <div
                    key={targetId}
                    className={cn(
                      'flex items-center gap-1.5 pl-1.5 pr-1 py-1 rounded-xl border text-xs font-medium shrink-0',
                      isDark
                        ? 'bg-arvdoul-purple/20 text-purple-200 border-arvdoul-purple/40'
                        : 'bg-purple-50 text-purple-900 border-purple-200'
                    )}
                  >
                    <LazyImage
                      src={u.photoURL}
                      alt={u.displayName}
                      className="w-5 h-5 rounded-full object-cover shrink-0"
                    />
                    <span className="max-w-[110px] truncate">{u.displayName}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${u.displayName || 'user'}`}
                      onClick={() => toggleUserSelection(u)}
                      className="min-w-[28px] min-h-[28px] flex items-center justify-center rounded-lg hover:bg-black/15 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Contacts & Search Directory */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
        {searchQuery.trim() ? (
          searchError ? (
            <div className="p-4">
              <ErrorState
                title="Search failed"
                message={searchError}
                onRetry={() => setSearchNonce((n) => n + 1)}
              />
            </div>
          ) : searching && mergedSearchList.length === 0 ? (
            <DirectorySkeleton isDark={isDark} count={5} />
          ) : mergedSearchList.length === 0 ? (
            <div className="p-10 text-center">
              <UserPlus className={cn('w-10 h-10 mx-auto mb-3 opacity-45', isDark ? 'text-slate-400' : 'text-slate-500')} />
              <p className={cn('text-sm font-medium', isDark ? 'text-slate-300' : 'text-slate-700')}>
                No users matched “{searchQuery.trim()}”
              </p>
              <p className={cn('text-xs mt-1', isDark ? 'text-slate-500' : 'text-slate-400')}>
                Try searching by display name or @username
              </p>
            </div>
          ) : (
            <div className="p-4 space-y-2">
              <p className={cn('text-xs font-semibold px-1', isDark ? 'text-slate-400' : 'text-slate-500')}>
                Results ({mergedSearchList.length})
              </p>
              <div className="space-y-1.5">
                {mergedSearchList.map((u, idx) => renderUserRow(u, idx))}
              </div>
            </div>
          )
        ) : loadingFriends && flatKeyboardList.length === 0 ? (
          <DirectorySkeleton isDark={isDark} count={6} />
        ) : friendsError && flatKeyboardList.length === 0 ? (
          <div className="p-4">
            <ErrorState
              title="Could not load your friends"
              message={friendsError}
              onRetry={() => setFriendsNonce((n) => n + 1)}
            />
          </div>
        ) : flatKeyboardList.length === 0 ? (
          <div className="p-10 text-center">
            <UserPlus className={cn('w-12 h-12 mx-auto mb-3 opacity-45', isDark ? 'text-slate-400' : 'text-slate-500')} />
            <p className={cn('text-sm font-semibold', isDark ? 'text-slate-200' : 'text-slate-800')}>
              No contacts available yet
            </p>
            <p className={cn('text-xs mt-1', isDark ? 'text-slate-400' : 'text-slate-500')}>
              Use the search bar above to find anyone on Arvdoul.
            </p>
          </div>
        ) : (
          <div className="p-4 space-y-5 pb-24 sm:pb-6">
            {mode === 'direct' && (
              <button
                type="button"
                onClick={() => setMode('group')}
                className={cn(
                  'w-full px-3.5 py-2.5 rounded-2xl border flex items-center justify-between gap-3 text-left transition-colors',
                  isDark
                    ? 'bg-[#090F2D] border-arvdoul-purple/30 hover:border-arvdoul-purple/60'
                    : 'bg-white border-purple-200 hover:border-purple-400'
                )}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className="w-10 h-10 rounded-full flex items-center justify-center text-white shrink-0 shadow-sm"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <Users className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold truncate">Create a group chat</p>
                    <p className={cn('text-xs truncate', isDark ? 'text-slate-400' : 'text-slate-500')}>
                      Message multiple friends in one space
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-purple-400 shrink-0" aria-hidden="true" />
              </button>
            )}

            {recentsFiltered.length > 0 && (
              <section aria-label="Recent conversations" className="space-y-2">
                <div className={cn('flex items-center gap-1.5 px-1 text-xs font-semibold', isDark ? 'text-slate-400' : 'text-slate-500')}>
                  <Clock className="w-3.5 h-3.5 text-purple-400" aria-hidden="true" />
                  <span>Recent</span>
                </div>
                <div className="space-y-1.5">
                  {recentsFiltered.map((u) => renderUserRow(u, keyboardCounter++))}
                </div>
              </section>
            )}

            {friendsFiltered.length > 0 && (
              <section aria-label="Friends" className="space-y-2">
                <div className={cn('flex items-center gap-1.5 px-1 text-xs font-semibold', isDark ? 'text-slate-400' : 'text-slate-500')}>
                  <Users className="w-3.5 h-3.5 text-purple-400" aria-hidden="true" />
                  <span>Friends ({friendsFiltered.length})</span>
                </div>
                <div className="space-y-1.5">
                  {friendsFiltered.map((u) => renderUserRow(u, keyboardCounter++))}
                </div>
              </section>
            )}

            {suggestedFiltered.length > 0 && (
              <section aria-label="Following and suggested" className="space-y-2">
                <div className={cn('flex items-center gap-1.5 px-1 text-xs font-semibold', isDark ? 'text-slate-400' : 'text-slate-500')}>
                  <Sparkles className="w-3.5 h-3.5 text-purple-400" aria-hidden="true" />
                  <span>Suggested</span>
                </div>
                <div className="space-y-1.5">
                  {suggestedFiltered.map((u) => renderUserRow(u, keyboardCounter++))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      {/* Sticky Bottom CTA when Group Mode or TopAppBar owns top chrome */}
      {(mode === 'group' || hasTopAppBar) && (
        <div
          className={cn(
            'shrink-0 border-t px-4 py-3 flex items-center justify-between gap-3 backdrop-blur-xl',
            isDark ? 'bg-[#050B24]/95 border-white/[0.08]' : 'bg-white/95 border-slate-200/80'
          )}
        >
          <span className={cn('text-xs font-medium truncate tabular-nums', isDark ? 'text-slate-400' : 'text-slate-500')}>
            {mode === 'group'
              ? selectedUsers.length < 2
                ? `Select ${2 - selectedUsers.length} more ${selectedUsers.length === 1 ? 'person' : 'people'} for a group`
                : `Group chat · ${selectedUsers.length} members selected`
              : 'Tap any person to open chat immediately'}
          </span>
          {mode === 'group' && (
            <button
              type="button"
              onClick={handleCreateConversation}
              disabled={selectedUsers.length < 2 || loading}
              className={cn(
                'min-h-[44px] px-5 rounded-xl text-xs font-bold transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                selectedUsers.length >= 2 && !loading
                  ? 'text-white hover:brightness-105 shadow-sm'
                  : isDark
                    ? 'bg-white/10 text-slate-500 cursor-not-allowed'
                    : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              )}
              style={selectedUsers.length >= 2 && !loading ? { background: BRAND_GRADIENT } : undefined}
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                `Create Group (${selectedUsers.length})`
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default NewConversationScreen;