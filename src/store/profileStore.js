import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
/**
 * Zustand store with Immer for profile state management.
 * Manages profile data, posts, follow status, and more.
 * 
 * Features:
 * - Profile loading with caching
 * - Follow/unfollow with optimistic updates
 * - Posts pagination
 * - Highlights and stories
 * - Level, balance, and position tracking
 * 
 * @author ARVDOUL Engineering Team
 * @version 1.0.0
 */
import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';

import { create } from 'zustand';
import {
  LOCAL_POSTS_KEY,
  patchWarmConnectionsFollow,
  patchWarmProfile,
  readWarmConnections,
  readWarmProfile,
  readWarmProfilePosts,
  readWarmPublicProfile,
  writeWarmProfile,
  writeWarmProfilePosts,
  writeWarmPublicProfile,
} from '../utils/localContentCache.js';
import { immer } from 'zustand/middleware/immer';
import { toast } from 'sonner';
import { useAppStore } from './appStore.js';
import { pickDisplayName, pickHandle, deriveHandle, resolveActorName } from '../services/profileReadModel.js';
import { countersManager } from '../utils/CountersManager.js';
import { isPostExpired } from '../utils/postLifecycle.js';

let _userServicePromise = null;
async function loadUserService() {
  if (!_userServicePromise) {
    _userServicePromise = import('../services/userService.js').then((m) => m.getUserService());
  }
  return _userServicePromise;
}

let _socialGraphServicePromise = null;
async function loadSocialGraphService() {
  if (!_socialGraphServicePromise) {
    _socialGraphServicePromise = import('../services/socialGraphService.js').then((m) => m.socialGraphService);
  }
  return _socialGraphServicePromise;
}

let _monetizationServicePromise = null;
async function loadMonetizationService() {
  if (!_monetizationServicePromise) {
    _monetizationServicePromise = import('../services/monetizationService.js').then((m) => m.getMonetizationService());
  }
  return _monetizationServicePromise;
}

let _analyticsServicePromise = null;
async function loadAnalyticsService() {
  if (!_analyticsServicePromise) {
    _analyticsServicePromise = import('../services/analyticsService.js').then((m) => m.getAnalyticsService());
  }
  return _analyticsServicePromise;
}

let _firestoreServicePromise = null;
async function loadFirestoreService() {
  if (!_firestoreServicePromise) {
    _firestoreServicePromise = import('../services/firestoreService.js').then((m) => m.firestoreService);
  }
  return _firestoreServicePromise;
}

let _storyServicePromise = null;
async function loadStoryService() {
  if (!_storyServicePromise) {
    _storyServicePromise = import('../services/storyService.js').then((m) => m.getStoryService());
  }
  return _storyServicePromise;
}

/**
 * Whether a profile grid read must use the approved-follower query shape — i.e.
 * omit the `authorIsPrivate == false` constraint the public shape requires.
 *
 * A private author's grid is only listable through the rule's follower branch
 * (`followEdgeExists(uid(), authorId)`), which the rule proves from the
 * constrained `authorId`; adding `authorIsPrivate == false` would exclude the
 * private author's own posts and return an empty grid. Only use this shape when
 * the target is private AND the viewer already follows it — everyone else keeps
 * the public shape, so an unconstrained (denied) list is never issued.
 */
function isApprovedFollowerView(get, userId, options) {
  const state = get();
  const profile = options.profile || state.profile;
  if (!profile || (profile.id !== userId && profile.uid !== userId)) return false;
  if (profile.isPrivate !== true) return false;
  const viewerUid = options.viewerId || state.viewerUid || useAppStore.getState().currentUser?.uid || null;
  if (!viewerUid || viewerUid === userId) return false;
  if (typeof options.isFollowing === 'boolean') return options.isFollowing;
  return state.followStatus?.isFollowing === true;
}

const initialState = {
  // Profile data
  profile: null,
  viewerUid: null,
  loading: false,
  error: null,
  errorCode: null,
  errorReason: null,
  errorRetryable: false,
  isOwner: false,
  
  // Follow status
  followStatus: null,
  followStatusTargetId: null,
  followLoading: false,
  
  // Mutual friends
  mutualFriends: [],
  mutualFriendsTotal: 0,
  mutualFriendsTruncated: false,
  // Distinguishes a resolved empty list ("No mutual friends") from an
  // unresolved/failed read. Without it the card rendered a failed fetch as a
  // measured "No mutual friends".
  mutualFriendsResolved: false,
  mutualFriendsLoading: false,
  
  // Posts
  posts: [],
  postsCount: null,
  postsLikesCount: null,
  postsLoading: false,
  postsHasMore: true,
  postsCursor: null,
  postsViewAs: null,
  postsError: null,
  friendCount: null,
  
  // Highlights
  highlights: [],
  highlightsLoading: false,
  highlightsError: null,
  
  // Stories
  stories: [],
  storiesLoading: false,
  storiesError: null,
  
  // Creator info
  level: null,
  experience: null,
  levelInfo: null,
  levelLoading: false,
  
  // Balance
  // Unknown until the economy service resolves; zero is a real balance.
  balance: null,
  balanceLoading: false,
  
  // Position
  position: null,
  positionLoading: false,

  // Saved Posts
  savedPosts: [],
  savedLoading: false,
  savedError: null,

  // Tagged Posts
  taggedPosts: [],
  taggedLoading: false,
  taggedError: null,

  // Shop Items
  shopItems: [],
  shopLoading: false,
  shopError: null,
  
  // UI state
  activeTab: 'posts',
  refreshKey: 0,
  // Monotonic request token. Every loadProfile call takes a new value and any
  // in-flight response whose token is stale is discarded, so a slow response
  // for a previous account or route cannot overwrite current state.
  requestSeq: 0,
  // Per-loader tokens for the same guard on the secondary profile loaders
  // (posts, highlights, saved, stories, level, balance, position). Without
  // these, switching accounts while one of them is in flight lets the old
  // account's data land in the new account's store (audit §26).
  loadSeq: {},
};

// Module-level deduplication and bounded LRU SWR cache so revisiting
// profiles paints instantly on low-RAM devices without leaking across accounts
// or viewAs perspectives.
const MAX_SWR_PROFILE_ENTRIES = 15;
const SWR_FRESH_MS = 60_000;
const SWR_MAX_AGE_MS = 300_000;

let _inFlightProfileKey = null;
let _inFlightProfilePromise = null;
let _lastCompletedProfileKey = null;
let _lastCompletedProfileAt = 0;
let _activeSwrKey = null;
let _activeSwrAliasKey = null;
const _swrProfileCache = new Map();
const _trackedProfileViews = new Set();
const _secondaryInflight = new Map();
const _inFlightFollowTargets = new Set();

function withStoreTimeout(promise, ms, label = 'Profile request') {
  let timerId;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timerId = setTimeout(() => reject(new Error(`${label} timed out`)), adaptiveTimeoutMs(ms, { minMs: 1 }));
    }),
  ]).finally(() => {
    if (timerId) clearTimeout(timerId);
  });
}

function buildViewTrackKey(viewerId, targetUid) {
  const today = new Date().toISOString().slice(0, 10);
  return `${viewerId}::${targetUid}::${today}`;
}

function buildSwrKey(userId, currentUserId, viewAs) {
  return `${String(userId || '').trim()}::${currentUserId ? String(currentUserId).trim() : ''}::${viewAs || 'default'}`;
}

function readSwrEntry(key) {
  if (!key) return null;
  const entry = _swrProfileCache.get(key);
  if (!entry) return null;
  const age = Date.now() - (entry.timestamp || 0);
  if (age > SWR_MAX_AGE_MS) {
    _swrProfileCache.delete(key);
    return null;
  }
  // Refresh LRU recency
  _swrProfileCache.delete(key);
  _swrProfileCache.set(key, entry);
  return { entry, isFresh: age <= SWR_FRESH_MS };
}

function writeSwrEntry(key, patch, { touchTimestamp = false } = {}) {
  if (!key || !patch) return;
  const prev = _swrProfileCache.get(key) || {};
  const next = {
    ...prev,
    ...patch,
    timestamp: touchTimestamp ? Date.now() : (prev.timestamp || Date.now()),
  };
  _swrProfileCache.delete(key);
  _swrProfileCache.set(key, next);
  while (_swrProfileCache.size > MAX_SWR_PROFILE_ENTRIES) {
    const oldestKey = _swrProfileCache.keys().next().value;
    _swrProfileCache.delete(oldestKey);
  }
}

function syncActiveSwrCache(targetUid, patch) {
  if (!targetUid) return;
  const matchesPrimary = _activeSwrKey && _activeSwrKey.startsWith(`${targetUid}::`);
  const matchesAlias = _activeSwrAliasKey && _activeSwrAliasKey.startsWith(`${targetUid}::`);
  if (matchesPrimary) writeSwrEntry(_activeSwrKey, patch);
  if (matchesAlias && _activeSwrAliasKey !== _activeSwrKey) {
    writeSwrEntry(_activeSwrAliasKey, patch);
  }
}

function applySwrToDraft(state, entry, userId, currentUserId) {
  const cachedProfile = entry.profile;
  const resolvedId = cachedProfile?.id || cachedProfile?.uid || userId;
  state.profile = cachedProfile || null;
  state.viewerUid = currentUserId || null;
  state.loading = false;
  state.error = null;
  state.isOwner = Boolean(currentUserId && (resolvedId === currentUserId || userId === currentUserId));
  state.followStatus = entry.followStatus ?? null;
  state.followStatusTargetId = entry.followStatusTargetId ?? resolvedId ?? null;
  state.mutualFriends = Array.isArray(entry.mutualFriends) ? entry.mutualFriends : [];
  state.mutualFriendsResolved = Boolean(entry.mutualFriendsResolved);
  state.mutualFriendsTotal = Number.isFinite(entry.mutualFriendsTotal)
    ? entry.mutualFriendsTotal
    : state.mutualFriends.length;
  state.mutualFriendsTruncated = entry.mutualFriendsTruncated === true;
  state.friendCount = entry.friendCount ?? null;
  state.level = entry.level ?? cachedProfile?.level ?? null;
  state.experience = entry.experience ?? null;
  state.balance = state.isOwner ? (entry.balance ?? null) : null;
  state.position = entry.position ?? null;
  if (Array.isArray(entry.posts)) {
    state.posts = entry.posts;
    state.postsCount = entry.postsCount ?? null;
    state.postsLikesCount = entry.postsLikesCount ?? null;
    state.postsHasMore = entry.postsHasMore ?? false;
    state.postsCursor = entry.postsCursor ?? null;
    state.postsError = null;
  }
  if (Array.isArray(entry.highlights)) {
    state.highlights = entry.highlights;
  }
  if (Array.isArray(entry.stories)) {
    state.stories = entry.stories;
  }
  if (Array.isArray(entry.taggedPosts)) {
    state.taggedPosts = entry.taggedPosts;
  }
}

export function isSwrFreshForTarget(userId, currentUserId, viewAs = 'default') {
  const hit = readSwrEntry(buildSwrKey(userId, currentUserId, viewAs));
  return Boolean(hit && hit.isFresh);
}

export function patchCachedProfile(userId, updates = {}) {
  if (!userId || !updates || typeof updates !== 'object') return;
  const target = String(userId).trim();
  const targetLower = target.toLowerCase();
  const activeOwnerUid = useAppStore.getState().currentUser?.uid || null;
  for (const [key, entry] of _swrProfileCache.entries()) {
    const cachedUid = entry?.profile?.id || entry?.profile?.uid;
    const cachedUsername = entry?.profile?.username?.toLowerCase?.();
    if (
      key.startsWith(`${target}::`) ||
      cachedUid === target ||
      (cachedUsername && `@${cachedUsername}` === targetLower) ||
      (cachedUsername && cachedUsername === targetLower)
    ) {
      writeSwrEntry(
        key,
        { profile: { ...(entry.profile || {}), ...updates } },
        { touchTimestamp: true }
      );
    }
  }
  if (activeOwnerUid && (target === activeOwnerUid || targetLower === activeOwnerUid.toLowerCase())) {
    patchWarmProfile(activeOwnerUid, updates);
  }
}

function patchSwrAfterFollowMutation(
  followerId,
  followingId,
  { isFollowing, requestStatus = null, followerDelta = 0, followingDelta = 0, friendDelta = 0 } = {}
) {
  for (const [key, entry] of _swrProfileCache.entries()) {
    if (!entry) continue;
    const cachedUid = entry?.profile?.id || entry?.profile?.uid;
    const isTargetEntry = key.startsWith(`${followingId}::`) || (followingId && cachedUid === followingId);
    const isActorEntry = key.startsWith(`${followerId}::`) || (followerId && cachedUid === followerId);
    if (!isTargetEntry && !isActorEntry) continue;

    const patch = {};
    if (isTargetEntry) {
      if (entry.profile && typeof entry.profile === 'object') {
        const nextProfile = { ...entry.profile };
        if (followerDelta && typeof nextProfile.followerCount === 'number' && Number.isFinite(nextProfile.followerCount)) {
          nextProfile.followerCount = Math.max(0, nextProfile.followerCount + followerDelta);
        }
        if (friendDelta && typeof nextProfile.friendCount === 'number' && Number.isFinite(nextProfile.friendCount)) {
          nextProfile.friendCount = Math.max(0, nextProfile.friendCount + friendDelta);
        }
        patch.profile = nextProfile;
      }
      const keyViewer = key.split('::')[1] || '';
      if ((followerId && keyViewer === followerId) || entry.followStatusTargetId === followingId) {
        const isFollower = Boolean(entry.followStatus?.isFollower);
        patch.followStatus = {
          ...(entry.followStatus || {}),
          isFollowing: Boolean(isFollowing),
          isMutualFriend: Boolean(isFollowing && isFollower),
          requestStatus,
        };
      }
      if (friendDelta && typeof entry.friendCount === 'number' && Number.isFinite(entry.friendCount)) {
        patch.friendCount = Math.max(0, entry.friendCount + friendDelta);
      }
    }
    if (isActorEntry) {
      const baseProfile = patch.profile || entry.profile;
      if (baseProfile && typeof baseProfile === 'object') {
        const nextProfile = { ...baseProfile };
        if (followingDelta && typeof nextProfile.followingCount === 'number' && Number.isFinite(nextProfile.followingCount)) {
          nextProfile.followingCount = Math.max(0, nextProfile.followingCount + followingDelta);
        }
        if (friendDelta && typeof nextProfile.friendCount === 'number' && Number.isFinite(nextProfile.friendCount)) {
          nextProfile.friendCount = Math.max(0, nextProfile.friendCount + friendDelta);
        }
        patch.profile = nextProfile;
      }
      if (friendDelta && typeof entry.friendCount === 'number' && Number.isFinite(entry.friendCount)) {
        patch.friendCount = Math.max(0, entry.friendCount + friendDelta);
      }
    }
    if (Object.keys(patch).length > 0) {
      writeSwrEntry(key, patch, { touchTimestamp: true });
    }
  }
}

export function invalidateProfileCache(userId) {
  if (!userId) return;
  const target = String(userId).trim();
  const targetLower = target.toLowerCase();
  for (const [key, entry] of [..._swrProfileCache.entries()]) {
    const cachedUid = entry?.profile?.id || entry?.profile?.uid;
    const cachedUsername = entry?.profile?.username?.toLowerCase?.();
    if (
      key.startsWith(`${target}::`) ||
      cachedUid === target ||
      (cachedUsername && `@${cachedUsername}` === targetLower) ||
      (cachedUsername && cachedUsername === targetLower)
    ) {
      _swrProfileCache.delete(key);
    }
  }
  if (_lastCompletedProfileKey && _lastCompletedProfileKey.startsWith(`${target}::`)) {
    _lastCompletedProfileKey = null;
    _lastCompletedProfileAt = 0;
  }
  if (_inFlightProfileKey && _inFlightProfileKey.startsWith(`${target}::`)) {
    _inFlightProfileKey = null;
    _inFlightProfilePromise = null;
  }
}

export const useProfileStore = create(
  immer((set, get) => ({
    ...initialState,

    // Take a fresh token for a named loader. Any response that resolves after a
    // newer load started (or after clear()) sees a mismatched token and is
    // discarded, so a slow account-A response can never populate account B.
    _startLoad: (key) => {
      const seq = (get().loadSeq?.[key] || 0) + 1;
      set((state) => {
        state.loadSeq[key] = seq;
      });
      return seq;
    },
    _isLoadCurrent: (key, seq) => get().loadSeq?.[key] === seq,

    /**
     * Synchronously seed the store with the already-hydrated AuthContext owner
     * profile snapshot so navigating to /profile paints immediately on frame 1
     * while the authoritative background refresh reconciles counts and slices.
     */
    hydrateOwnerSnapshot: (userId, authProfile) => {
      if (!userId || !authProfile || typeof authProfile !== 'object') return false;
      const profileUid = authProfile.uid || authProfile.id;
      if (profileUid && profileUid !== userId) return false;
      const hasFirestoreFields = Boolean(
        authProfile.createdAt ||
        authProfile.updatedAt ||
        authProfile.profileCompletedAt ||
        (typeof authProfile.bio === 'string' && authProfile.bio.trim().length > 0) ||
        (typeof authProfile.username === 'string' && authProfile.username.trim().length > 0) ||
        typeof authProfile.followerCount === 'number'
      );
      if (!hasFirestoreFields) return false;
      const current = get();
      const existingMatches =
        current.profile &&
        (current.profile.uid === userId || current.profile.id === userId) &&
        !current.error;
      if (existingMatches) {
        const syncedFields = [
          'bio',
          'tagline',
          'displayName',
          'username',
          'photoURL',
          'location',
          'locationPrivacy',
          'website',
          'links',
          'pronouns',
          'profession',
          'education',
          'gender',
          'profileType',
          'isPrivate',
          'privacy',
          'defaultTab',
          'creatorCategory',
          'inquiriesEmail',
          'tipMessage',
          'heraldicMotto',
          'showLevel',
          'showReputation',
          'showStreak',
          'followerCount',
          'followingCount',
          'friendCount',
          'postCount',
          'postsCount',
          'likesReceived',
          'postsLikesCount',
          'level',
          'experience',
          'xp',
          'activeStreak',
          'activeDaysCount',
          'lastActiveDay',
          'reputation',
          'reputationScore',
          'coins',
          'isCreator',
          'creatorStatus',
          'creatorTier',
          'isVerified',
          'activeTitle',
        ];
        const hasDiff = syncedFields.some((k) => {
          if (!(k in authProfile)) return false;
          const nextVal = authProfile[k];
          const prevVal = current.profile[k];
          if (nextVal === prevVal) return false;
          if (nextVal && prevVal && typeof nextVal === 'object' && typeof prevVal === 'object') {
            try {
              return JSON.stringify(nextVal) !== JSON.stringify(prevVal);
            } catch {
              return true;
            }
          }
          return true;
        });
        if (!hasDiff) {
          return true;
        }
        const mergedNext = { ...current.profile, ...authProfile, id: userId, uid: userId };
        countersManager.hydrateFromCache({
          items: [mergedNext],
          collection: 'users',
          fields: ['followerCount', 'followingCount'],
          scope: 'top',
        });
        for (const countKey of ['followerCount', 'followingCount', 'friendCount', 'postCount', 'postsCount', 'likesReceived', 'postsLikesCount']) {
          const prevNum = Number(current.profile?.[countKey]);
          const nextNum = Number(mergedNext[countKey]);
          if (Number.isFinite(prevNum) && prevNum > 0 && (!Number.isFinite(nextNum) || nextNum === 0)) {
            mergedNext[countKey] = current.profile[countKey];
          }
        }
        if (typeof current.postsCount === 'number' && Number.isFinite(current.postsCount)) {
          const curPost = Number(mergedNext.postCount);
          if (!Number.isFinite(curPost) || current.postsCount > curPost) {
            mergedNext.postCount = current.postsCount;
          }
        }
        if (typeof current.postsLikesCount === 'number' && Number.isFinite(current.postsLikesCount)) {
          const curLikes = Number(mergedNext.likesReceived);
          if (!Number.isFinite(curLikes) || current.postsLikesCount > curLikes) {
            mergedNext.likesReceived = current.postsLikesCount;
          }
        }
        if (typeof current.friendCount === 'number' && Number.isFinite(current.friendCount) && current.friendCount > 0) {
          const curFriends = Number(mergedNext.friendCount);
          if (!Number.isFinite(curFriends) || curFriends === 0) {
            mergedNext.friendCount = current.friendCount;
          }
        }
        const rawHydratedXp = authProfile.experience ?? authProfile.xp;
        const rawHydratedPosts = mergedNext.postCount ?? mergedNext.postsCount;
        const rawHydratedLikes = mergedNext.likesReceived ?? mergedNext.postsLikesCount ?? mergedNext.metrics?.likesCount ?? mergedNext.metrics?.totalLikes;
        const rawHydratedCoins = mergedNext.coins ?? mergedNext.coinBalance;
        set((state) => {
          state.profile = mergedNext;
          if (typeof mergedNext.friendCount === 'number' && Number.isFinite(mergedNext.friendCount)) {
            state.friendCount = (state.friendCount !== null && state.friendCount > 0 && mergedNext.friendCount === 0)
              ? state.friendCount
              : mergedNext.friendCount;
          }
          if (rawHydratedPosts !== undefined && rawHydratedPosts !== null && Number.isFinite(Number(rawHydratedPosts))) {
            state.postsCount = state.postsCount != null ? Math.max(state.postsCount, Number(rawHydratedPosts)) : Number(rawHydratedPosts);
          }
          if (rawHydratedLikes !== undefined && rawHydratedLikes !== null && Number.isFinite(Number(rawHydratedLikes))) {
            state.postsLikesCount = state.postsLikesCount != null ? Math.max(state.postsLikesCount, Number(rawHydratedLikes)) : Number(rawHydratedLikes);
          }
          if (rawHydratedCoins !== undefined && rawHydratedCoins !== null && Number.isFinite(Number(rawHydratedCoins))) {
            state.balance = Number(rawHydratedCoins);
          }
          if (typeof authProfile.level === 'number' && Number.isFinite(authProfile.level)) {
            state.level = authProfile.level;
          }
          if (rawHydratedXp !== undefined && rawHydratedXp !== null && Number.isFinite(Number(rawHydratedXp))) {
            state.experience = Number(rawHydratedXp);
          }
          state.loading = false;
        });
        return true;
      }
      const warmOwner = readWarmProfile(userId);
      const rawInitXp = authProfile.experience ?? authProfile.xp ?? warmOwner?.experience ?? warmOwner?.xp;
      const hydratedOwner = { ...(warmOwner || {}), ...authProfile, id: userId, uid: userId };
      countersManager.hydrateFromCache({
        items: [hydratedOwner],
        collection: 'users',
        fields: ['followerCount', 'followingCount'],
        scope: 'top',
      });
      if (warmOwner) {
        for (const countKey of ['followerCount', 'followingCount', 'friendCount', 'postCount', 'postsCount', 'likesReceived', 'postsLikesCount']) {
          const warmNum = Number(warmOwner[countKey]);
          const nextNum = Number(hydratedOwner[countKey]);
          if (Number.isFinite(warmNum) && warmNum > 0 && (!Number.isFinite(nextNum) || nextNum === 0)) {
            hydratedOwner[countKey] = warmOwner[countKey];
          }
        }
      }
      const rawInitPosts = hydratedOwner.postCount ?? hydratedOwner.postsCount;
      const rawInitLikes = hydratedOwner.likesReceived ?? hydratedOwner.postsLikesCount ?? hydratedOwner.metrics?.likesCount ?? hydratedOwner.metrics?.totalLikes;
      const rawInitFriends = hydratedOwner.friendCount ?? hydratedOwner.friendsCount;
      const rawInitCoins = hydratedOwner.coins ?? hydratedOwner.coinBalance ?? warmOwner?.coins ?? warmOwner?.coinBalance;
      set((state) => {
        state.profile = hydratedOwner;
        state.viewerUid = userId;
        state.isOwner = true;
        state.loading = false;
        state.error = null;
        state.errorCode = null;
        state.errorReason = null;
        state.errorRetryable = false;
        if (typeof authProfile.level === 'number' && Number.isFinite(authProfile.level)) {
          state.level = authProfile.level;
        } else if (typeof warmOwner?.level === 'number' && Number.isFinite(warmOwner.level)) {
          state.level = warmOwner.level;
        }
        if (rawInitXp !== undefined && rawInitXp !== null && Number.isFinite(Number(rawInitXp))) {
          state.experience = Number(rawInitXp);
        }
        if (typeof rawInitFriends === 'number' && Number.isFinite(rawInitFriends)) {
          state.friendCount = rawInitFriends;
        }
        if (rawInitPosts !== undefined && rawInitPosts !== null && Number.isFinite(Number(rawInitPosts))) {
          state.postsCount = Number(rawInitPosts);
        }
        if (rawInitLikes !== undefined && rawInitLikes !== null && Number.isFinite(Number(rawInitLikes))) {
          state.postsLikesCount = Number(rawInitLikes);
        }
        if (rawInitCoins !== undefined && rawInitCoins !== null && Number.isFinite(Number(rawInitCoins))) {
          state.balance = Number(rawInitCoins);
        }
      });
      return true;
    },

    /**
     * Load user profile with all related data
     * @param {string} userId - User ID to load
     * @param {string} currentUserId - Current logged in user ID
     * @param {Object} [options={}] - Query options (e.g. viewAs)
     */
    loadProfile: async (userId, currentUserId, options = {}) => {
      if (!userId) return;

      const dedupeKey = buildSwrKey(userId, currentUserId, options?.viewAs);
      let swrHit = null;
      if (!options?.force) {
        if (_inFlightProfileKey === dedupeKey && _inFlightProfilePromise) {
          return _inFlightProfilePromise;
        }
        if (
          _lastCompletedProfileKey === dedupeKey &&
          Date.now() - _lastCompletedProfileAt < 2000 &&
          get().profile &&
          !get().error
        ) {
          return;
        }
        swrHit = readSwrEntry(dedupeKey);
        if (!swrHit?.entry?.profile && !options?.viewAs && currentUserId && userId === currentUserId) {
          const warmOwner = readWarmProfile(currentUserId);
          if (warmOwner) {
            const rawPosts = warmOwner.postCount ?? warmOwner.postsCount;
            const rawLikes = warmOwner.likesReceived ?? warmOwner.postsLikesCount ?? warmOwner.metrics?.likesCount ?? warmOwner.metrics?.totalLikes;
            swrHit = {
              entry: {
                profile: warmOwner,
                followStatus: null,
                followStatusTargetId: warmOwner.uid || warmOwner.id || currentUserId,
                friendCount: typeof warmOwner.friendCount === 'number' ? warmOwner.friendCount : null,
                postsCount: rawPosts != null && Number.isFinite(Number(rawPosts)) ? Number(rawPosts) : null,
                postsLikesCount: rawLikes != null && Number.isFinite(Number(rawLikes)) ? Number(rawLikes) : null,
                level: warmOwner.level ?? null,
                experience: warmOwner.experience ?? warmOwner.xp ?? null,
              },
              isFresh: false,
            };
          }
        }
        if (!swrHit?.entry?.profile && !options?.viewAs && (!currentUserId || userId !== currentUserId)) {
          const warmPub = readWarmPublicProfile(currentUserId, userId);
          if (warmPub && !warmPub.isBlocked) {
            swrHit = {
              entry: {
                profile: warmPub,
                followStatus: null,
                followStatusTargetId: warmPub.uid || warmPub.id || userId,
                friendCount: typeof warmPub.friendCount === 'number' ? warmPub.friendCount : null,
                level: warmPub.level ?? null,
                experience: warmPub.experience ?? warmPub.xp ?? null,
              },
              isFresh: false,
            };
          }
        }
      } else {
        _inFlightProfileKey = null;
        _inFlightProfilePromise = null;
        _lastCompletedProfileKey = null;
        _lastCompletedProfileAt = 0;
        _swrProfileCache.delete(dedupeKey);
      }

      const isBackgroundRevalidate = Boolean(swrHit && swrHit.entry?.profile && !swrHit.isFresh);

      if (swrHit?.entry?.profile) {
        _activeSwrKey = dedupeKey;
        const cachedUid = swrHit.entry.profile.id || swrHit.entry.profile.uid;
        _activeSwrAliasKey = cachedUid ? buildSwrKey(cachedUid, currentUserId, options?.viewAs) : null;
        const hydratedSwrProfile = { ...swrHit.entry.profile };
        countersManager.hydrateFromCache({
          items: [hydratedSwrProfile],
          collection: 'users',
          fields: ['followerCount', 'followingCount'],
          scope: 'top',
        });
        const hydratedEntry = { ...swrHit.entry, profile: hydratedSwrProfile };
        set((state) => {
          applySwrToDraft(state, hydratedEntry, userId, currentUserId);
        });
        if (swrHit.isFresh) {
          _lastCompletedProfileKey = dedupeKey;
          _lastCompletedProfileAt = Date.now();
          const isOwnerHit = Boolean(currentUserId && (cachedUid === currentUserId || userId === currentUserId));
          if (!isOwnerHit && currentUserId && cachedUid && !options?.viewAs) {
            const viewKey = buildViewTrackKey(currentUserId, cachedUid);
            if (!_trackedProfileViews.has(viewKey)) {
              if (_trackedProfileViews.size > 200) _trackedProfileViews.clear();
              _trackedProfileViews.add(viewKey);
              loadAnalyticsService()
                .then((analyticsService) => analyticsService.trackProfileView(currentUserId, cachedUid))
                .then((ok) => { if (ok === false) _trackedProfileViews.delete(viewKey); })
                .catch((e) => {
                  _trackedProfileViews.delete(viewKey);
                  __log.warn('Profile view not tracked', e?.message);
                });
            }
          }
          return;
        }
      }

      const prevProfile = get().profile;
      const prevId = prevProfile?.id || prevProfile?.uid;
      const prevUsername = prevProfile?.username?.toLowerCase();
      const normalizedTarget = String(userId).replace(/^@/, '').toLowerCase().trim();
      const isSwitchingTarget = Boolean(
        !isBackgroundRevalidate &&
        prevProfile &&
        prevId !== userId &&
        prevId?.toLowerCase() !== normalizedTarget &&
        prevUsername !== normalizedTarget
      );
      if (isSwitchingTarget) {
        _lastCompletedProfileKey = null;
        _lastCompletedProfileAt = 0;
      }

      const requestId = get().requestSeq + 1;
      set((state) => {
        state.requestSeq = requestId;
        state.viewerUid = currentUserId || null;
        if (!isBackgroundRevalidate) {
          // Every profile target/refresh invalidates older secondary loaders.
          // Otherwise a slow posts/highlights/stories response can land after a
          // newer route has begun loading, even when the profile request token
          // itself correctly rejects the stale profile response.
          for (const key of ['posts', 'highlights', 'saved', 'shop', 'stories', 'level', 'balance', 'position', 'followStatus', 'mutualFriends']) {
            state.loadSeq[key] = (state.loadSeq[key] || 0) + 1;
          }
          state.loading = true;
          state.error = null;
          state.errorCode = null;
          state.errorReason = null;
          state.errorRetryable = false;
          // A new profile load invalidates any prior mutual-friends result.
          state.mutualFriends = [];
          state.mutualFriendsResolved = false;
          state.mutualFriendsTotal = 0;
          state.mutualFriendsTruncated = false;
        }
        if (isSwitchingTarget) {
          state.profile = null;
          state.isOwner = Boolean(currentUserId && userId === currentUserId);
          state.level = null;
          state.balance = null;
          state.position = null;
          state.friendCount = null;
          state.posts = [];
          state.postsCount = null;
          state.postsLikesCount = null;
          state.postsHasMore = true;
          state.postsCursor = null;
          state.postsViewAs = null;
          state.postsError = null;
          state.highlights = [];
          state.stories = [];
          state.savedPosts = [];
          state.followStatus = null;
          state.followStatusTargetId = null;
          state.experience = null;
          state.levelInfo = null;
        }
      });

      const runLoad = (async () => {
      
      try {
        const userService = await loadUserService();
        // Non-critical chunks start now but must not gate the profile read:
        // monetization/analytics used to be awaited before getUserProfile.
        const monetizationServicePromise = loadMonetizationService().catch(() => null);
        const analyticsServicePromise = loadAnalyticsService().catch(() => null);

        const isOwner = userId === currentUserId;

        // Fetch profile with requester context and viewAs projection
        const profile = await raceWithTimeout(
          userService.getUserProfile(userId, currentUserId, { ...options, throwOnReadError: true }),
          15000,
          { timeoutError: 'Profile request timed out', adaptive: false },
        );
        const resolvedUid = profile?.id || profile?.uid || userId;

        // Drop a stale response (account switch / newer navigation) — N013.
        if (get().requestSeq !== requestId) return;

        // `getUserProfile` returns null only when the account document does not
        // exist. A missing account is a not-found state, not a shell profile
        // built from the raw uid (that rendered a fake identity with zeroed
        // counts and hid the not-found UI).
        if (!profile && !isOwner) {
          set((state) => {
            state.profile = null;
            state.loading = false;
            state.error = 'This profile is unavailable or may have been deleted.';
            state.errorCode = 'profile/not-found';
            state.errorReason = 'not-found';
            state.errorRetryable = false;
            state.isOwner = false;
            state.friendCount = null;
            state.balance = null;
            state.level = null;
            state.experience = null;
            state.levelInfo = null;
            state.followStatus = null;
            state.posts = [];
          });
          return;
        }

        // Resolve base profile immediately so Hero + Metrics render without waiting
        // for Cloud Functions (getMutualFriends) or secondary economy calls.
        const appStoreUser = useAppStore.getState().currentUser;
        const appCurrentUser = isOwner && appStoreUser?.uid === currentUserId ? appStoreUser : null;
        const effectiveUid = isOwner ? currentUserId : null;
        const fallbackDisplayName = isOwner
          ? pickDisplayName(
              [appCurrentUser?.displayName, appCurrentUser?.name, deriveHandle(appCurrentUser?.email)],
              { fallback: resolveActorName([], effectiveUid || userId) }
            )
          : resolveActorName([], userId);
        const fallbackUsername = isOwner
          ? pickHandle([appCurrentUser?.username, deriveHandle(appCurrentUser?.email)])
          : null;

        const baseResolvedProfile = profile ? {
          ...profile,
          displayName: isOwner
            ? pickDisplayName([profile.displayName, appCurrentUser?.displayName], { fallback: fallbackDisplayName })
            : pickDisplayName([profile.displayName, profile.name], { fallback: resolveActorName([], resolvedUid || userId) }),
          username: pickHandle([profile.username]) || fallbackUsername,
        } : {
          id: userId || effectiveUid || null,
          uid: userId || effectiveUid || null,
          username: fallbackUsername,
          displayName: fallbackDisplayName,
          bio: isOwner && typeof appCurrentUser?.bio === 'string' ? appCurrentUser.bio : '',
          photoURL: isOwner ? (appCurrentUser?.photoURL || null) : null,
          isVerified: false,
          isCreator: false,
          canViewActivity: false,
          canViewAchievements: false,
          canViewTitles: false,
          canViewFollowersList: false,
          canViewFollowingList: false,
          canViewFriendsList: false,
        };

        try {
          countersManager.hydrateFromCache({
            items: [baseResolvedProfile],
            collection: 'users',
            fields: ['followerCount', 'followingCount'],
            scope: 'top',
          });
        } catch (error) { logIgnored('src/store/profileStore.js:879')(error); /* ignore */ }

        const currentSnap = get();
        const sameTargetSnap =
          currentSnap.profile &&
          (currentSnap.profile.id === resolvedUid ||
            currentSnap.profile.uid === resolvedUid ||
            currentSnap.profile.id === userId ||
            currentSnap.profile.uid === userId);
        if (sameTargetSnap) {
          for (const countKey of ['followerCount', 'followingCount', 'friendCount', 'postCount', 'postsCount', 'likesReceived', 'postsLikesCount']) {
            const prevNum = Number(currentSnap.profile[countKey]);
            const nextNum = Number(baseResolvedProfile[countKey]);
            if (Number.isFinite(prevNum) && prevNum > 0 && (!Number.isFinite(nextNum) || nextNum === 0)) {
              baseResolvedProfile[countKey] = currentSnap.profile[countKey];
            }
          }
          if (typeof currentSnap.postsCount === 'number' && Number.isFinite(currentSnap.postsCount)) {
            const curP = Number(baseResolvedProfile.postCount);
            if (!Number.isFinite(curP) || currentSnap.postsCount > curP) {
              baseResolvedProfile.postCount = currentSnap.postsCount;
            }
          }
        }
        const existingLikesCount = sameTargetSnap ? currentSnap.postsLikesCount : null;
        if (typeof existingLikesCount === 'number' && Number.isFinite(existingLikesCount)) {
          const curL = Number(baseResolvedProfile.likesReceived);
          if (!Number.isFinite(curL) || existingLikesCount > curL) {
            baseResolvedProfile.likesReceived = existingLikesCount;
          }
        }

        const canReadFriendsCount =
          Boolean(resolvedUid) &&
          !profile?.isBlocked &&
          (isOwner || profile?.canViewFriendsList === true);

        const initialBalance = isOwner && typeof baseResolvedProfile.coins === 'number' && Number.isFinite(baseResolvedProfile.coins)
          ? baseResolvedProfile.coins
          : (isOwner && sameTargetSnap && typeof currentSnap.balance === 'number' ? currentSnap.balance : null);
        const rawBaseXp = baseResolvedProfile.experience ?? baseResolvedProfile.xp ?? null;
        const warmFriendsCount = (isOwner && canReadFriendsCount && resolvedUid)
          ? (() => {
              const warm = readWarmConnections(resolvedUid, resolvedUid);
              return Array.isArray(warm?.friends) ? warm.friends.length : null;
            })()
          : null;
        const initialFriendCount = canReadFriendsCount
          ? (typeof baseResolvedProfile.friendCount === 'number' && Number.isFinite(baseResolvedProfile.friendCount) &&
              !(baseResolvedProfile.friendCount === 0 && ((sameTargetSnap && currentSnap.friendCount > 0) || (warmFriendsCount && warmFriendsCount > 0)))
              ? baseResolvedProfile.friendCount
              : (sameTargetSnap && typeof currentSnap.friendCount === 'number' ? currentSnap.friendCount : warmFriendsCount))
          : null;

        set((state) => {
          state.profile = baseResolvedProfile;
          state.loading = false;
          state.error = null;
          state.errorCode = null;
          state.errorReason = null;
          state.errorRetryable = false;
          state.isOwner = isOwner;
          state.followStatusTargetId = resolvedUid || userId;
          if (initialFriendCount !== null) state.friendCount = initialFriendCount;
          state.level = baseResolvedProfile.level ?? null;
          state.experience = rawBaseXp !== null && Number.isFinite(Number(rawBaseXp)) ? Number(rawBaseXp) : null;
          if (initialBalance !== null) state.balance = initialBalance;
        });

        // Track profile view immediately using resolvedUid (before background hydration finishes)
        if (!isOwner && currentUserId && resolvedUid && !options?.viewAs) {
          const viewKey = buildViewTrackKey(currentUserId, resolvedUid);
          if (!_trackedProfileViews.has(viewKey)) {
            if (_trackedProfileViews.size > 200) _trackedProfileViews.clear();
            _trackedProfileViews.add(viewKey);
            analyticsServicePromise
              .then((analyticsService) => analyticsService?.trackProfileView?.(currentUserId, resolvedUid))
              .then((ok) => { if (ok === false) _trackedProfileViews.delete(viewKey); })
              .catch((e) => {
                _trackedProfileViews.delete(viewKey);
                __log.warn('Profile view not tracked', e?.message);
              });
          }
        }

        // `getUserProfile` already resolved the relationship to project the
        // profile, so reuse those flags instead of issuing a second graph read
        // on the critical path. Only an unresolved relation needs the fallback.
        const seededFollowStatus = (!isOwner && currentUserId && baseResolvedProfile.relationshipResolved)
          ? {
              isFollowing: Boolean(baseResolvedProfile.isFollowing),
              isFollower: Boolean(baseResolvedProfile.isFollower),
              isMutualFriend: Boolean(baseResolvedProfile.isMutualFriend),
              requestStatus: baseResolvedProfile.requestStatus || null,
            }
          : null;
        let followStatus = seededFollowStatus;
        if (seededFollowStatus) {
          set((state) => {
            state.followStatus = seededFollowStatus;
            state.followStatusTargetId = resolvedUid || userId;
          });
        } else if (!isOwner && currentUserId) {
          try {
            followStatus = await withStoreTimeout(
              userService.getFollowStatus(currentUserId, resolvedUid),
              1200,
              'followStatus'
            );
          } catch (followErr) {
            __log.warn('Could not fetch follow status:', followErr);
          }
        }

        if (get().requestSeq !== requestId) return;
        if (followStatus !== null) {
          set((state) => {
            state.followStatus = followStatus;
            state.followStatusTargetId = resolvedUid || userId;
          });
        }

        const aliasKey = resolvedUid ? buildSwrKey(resolvedUid, currentUserId, options?.viewAs) : null;
        const level = baseResolvedProfile?.level ?? null;

        const baseSwrPayload = {
          profile: baseResolvedProfile,
          followStatus,
          followStatusTargetId: resolvedUid || userId,
          mutualFriends: get().mutualFriends || [],
          mutualFriendsResolved: isOwner ? true : Boolean(get().mutualFriendsResolved),
          mutualFriendsTotal: get().mutualFriendsTotal || 0,
          mutualFriendsTruncated: Boolean(get().mutualFriendsTruncated),
          friendCount: initialFriendCount,
          level: baseResolvedProfile.level ?? level ?? null,
          experience:
            rawBaseXp !== null && Number.isFinite(Number(rawBaseXp)) ? Number(rawBaseXp) : null,
          balance: initialBalance,
          position: get().position || null,
        };
        _activeSwrKey = dedupeKey;
        _activeSwrAliasKey = aliasKey;
        writeSwrEntry(dedupeKey, baseSwrPayload, { touchTimestamp: true });
        if (aliasKey && aliasKey !== dedupeKey) {
          writeSwrEntry(aliasKey, baseSwrPayload, { touchTimestamp: true });
        }
        if (isOwner && !options?.viewAs && resolvedUid && baseResolvedProfile?.isProfileComplete !== false) {
          try {
            const warm = readWarmProfile(resolvedUid) || {};
            writeWarmProfile(resolvedUid, { ...warm, ...baseResolvedProfile, uid: resolvedUid, id: resolvedUid });
          } catch (warmErr) {
            __log.warn('Warm profile write failed:', warmErr?.message);
          }
        } else if (!isOwner && !options?.viewAs && resolvedUid && baseResolvedProfile && !baseResolvedProfile.isBlocked) {
          try {
            writeWarmPublicProfile(currentUserId, userId, baseResolvedProfile);
          } catch (error) { logIgnored('src/store/profileStore.js:1031')(error); /* ignore */ }
        }
        _lastCompletedProfileKey = dedupeKey;
        _lastCompletedProfileAt = Date.now();

        // Non-blocking background enrichment for counts, mutual friends, balance, and position
        void Promise.allSettled([
          (!isOwner && currentUserId && canReadFriendsCount)
            ? withStoreTimeout(userService.getMutualFriends(currentUserId, resolvedUid), 4500, 'mutualFriends')
            : Promise.resolve({ mutualFriends: [] }),
          canReadFriendsCount
            ? ((typeof baseResolvedProfile?.friendCount === 'number' && !options?.force &&
                (baseResolvedProfile.friendCount > 0 ||
                  !(Number(baseResolvedProfile.followerCount) > 0 && Number(baseResolvedProfile.followingCount) > 0)))
                ? Promise.resolve(baseResolvedProfile.friendCount)
                : loadSocialGraphService().then((sg) =>
                    typeof sg?.getFriendCount === 'function'
                      ? withStoreTimeout(sg.getFriendCount(resolvedUid), 4500, 'friendCount')
                      : null
                  ))
            : Promise.resolve(null),
          isOwner
            ? (initialBalance !== null && !options?.force
                ? Promise.resolve(initialBalance)
                : monetizationServicePromise.then((svc) => (
                    svc ? svc.getBalance(resolvedUid, { forceRefresh: Boolean(options?.force) }) : initialBalance
                  )))
            : Promise.resolve(null),
          monetizationServicePromise.then((svc) => (svc ? svc.getUserPosition(resolvedUid, profile?.gender) : null)),
        ]).then(([mutualSettled, friendCountSettled, balanceSettled, positionSettled]) => {
          if (get().requestSeq !== requestId) return;

          let mutualFriends = [];
          let mutualFriendsResolved = false;
          let mutualFriendsTotal = 0;
          let mutualFriendsTruncated = false;
          if (!isOwner && currentUserId) {
            if (mutualSettled.status === 'fulfilled') {
              const mutualResult = mutualSettled.value;
              if (mutualResult?.success !== false && !mutualResult?.permissionDenied) {
                mutualFriends = Array.isArray(mutualResult?.mutualFriends) ? mutualResult.mutualFriends : [];
                mutualFriendsResolved = true;
                mutualFriendsTotal = Number.isFinite(mutualResult?.totalCount)
                  ? mutualResult.totalCount
                  : mutualFriends.length;
                mutualFriendsTruncated = mutualResult?.truncated === true;
              }
            }
          } else {
            mutualFriendsResolved = true;
          }

          const settledFriendNum =
            friendCountSettled.status === 'fulfilled' && typeof friendCountSettled.value === 'number'
              ? friendCountSettled.value
              : null;
          const liveBeforeBg = get();
          const existingStoreFriend =
            liveBeforeBg.profile && (liveBeforeBg.profile.id === resolvedUid || liveBeforeBg.profile.uid === resolvedUid)
              ? liveBeforeBg.friendCount
              : null;
          const friendCount = settledFriendNum !== null
            ? settledFriendNum
            : (existingStoreFriend !== null ? existingStoreFriend : initialFriendCount);

          const balanceResult = isOwner
            ? (balanceSettled.status === 'fulfilled' && typeof balanceSettled.value === 'number'
                ? balanceSettled.value
                : (typeof liveBeforeBg.balance === 'number' ? liveBeforeBg.balance : initialBalance))
            : null;
          const balance = typeof balanceResult === 'number' ? balanceResult : null;

          const position = positionSettled.status === 'fulfilled' ? positionSettled.value : null;

          let committedProfile = baseResolvedProfile;
          set((state) => {
            const live =
              state.profile && (state.profile.id === resolvedUid || state.profile.uid === resolvedUid)
                ? state.profile
                : null;
            const merged = profile
              ? {
                  ...baseResolvedProfile,
                  ...(live ? {
                    // Preserve any live post/like/follower/following counts updated by concurrent loadPosts or follow mutations
                    followerCount: live.followerCount ?? baseResolvedProfile.followerCount,
                    followingCount: live.followingCount ?? baseResolvedProfile.followingCount,
                    postCount:
                      typeof state.postsCount === 'number'
                        ? Math.max(state.postsCount, Number(live.postCount ?? baseResolvedProfile.postCount ?? 0))
                        : (live.postCount ?? baseResolvedProfile.postCount),
                    likesReceived:
                      typeof state.postsLikesCount === 'number'
                        ? Math.max(state.postsLikesCount, Number(live.likesReceived ?? baseResolvedProfile.likesReceived ?? 0))
                        : (live.likesReceived ?? baseResolvedProfile.likesReceived),
                  } : {}),
                  ...(friendCount !== null && canReadFriendsCount ? { friendCount } : {}),
                }
              : (live || baseResolvedProfile);
            committedProfile = merged;
            state.profile = merged;
            state.mutualFriends = mutualFriends;
            state.mutualFriendsResolved = mutualFriendsResolved;
            if (friendCount !== null) state.friendCount = friendCount;
            if (balance !== null) state.balance = balance;
            if (position !== null) state.position = position;
          });
          const resolvedProfile = committedProfile;

          const enrichedPayload = {
            ...baseSwrPayload,
            profile: resolvedProfile,
            mutualFriends,
            mutualFriendsResolved,
            mutualFriendsTotal,
            mutualFriendsTruncated,
            friendCount,
            balance,
            position,
          };
          writeSwrEntry(dedupeKey, enrichedPayload, { touchTimestamp: true });
          if (aliasKey && aliasKey !== dedupeKey) {
            writeSwrEntry(aliasKey, enrichedPayload, { touchTimestamp: true });
          }
          if (isOwner && !options?.viewAs && resolvedUid && resolvedProfile?.isProfileComplete !== false) {
            try {
              const warm = readWarmProfile(resolvedUid) || {};
              writeWarmProfile(resolvedUid, { ...warm, ...resolvedProfile, uid: resolvedUid, id: resolvedUid });
            } catch (warmErr) {
              __log.warn('Warm profile enrichment write failed:', warmErr?.message);
            }
          } else if (!isOwner && !options?.viewAs && resolvedUid && resolvedProfile && !resolvedProfile.isBlocked) {
            try {
              writeWarmPublicProfile(currentUserId, userId, resolvedProfile);
            } catch (error) { logIgnored('src/store/profileStore.js:1161')(error); /* ignore */ }
          }
        }).catch((bgErr) => {
          __log.warn('Background profile enrichment skipped:', bgErr?.message);
        });
      } catch (error) {
        if (isBackgroundRevalidate) {
          __log.warn('Background profile revalidation failed:', error?.message);
          return;
        }
        __log.warn('Load profile handled gracefully with fallback', {
          userId: String(userId || '').slice(0, 14),
          code: error?.code || null,
          reason: error?.reason || null,
          stage: error?.stage || null,
          retryable: error?.retryable !== false,
          message: error?.message || null,
        });
        const effectiveUid = currentUserId || null;
        const isOwner = Boolean(currentUserId && (!userId || userId === effectiveUid));
        const appStoreUser = useAppStore.getState().currentUser;
        const localAuth = isOwner && appStoreUser?.uid === currentUserId ? appStoreUser : {};

        const rawDisplayName = isOwner ? (localAuth.displayName || localAuth.name) : null;
        const fallbackDisplayName = isOwner
          ? pickDisplayName(
              [rawDisplayName, deriveHandle(localAuth.email)],
              { fallback: resolveActorName([], effectiveUid || userId) }
            )
          : resolveActorName([], userId);
        const fallbackUsername = isOwner
          ? pickHandle([localAuth.username, deriveHandle(localAuth.email)])
          : null;

        const fallbackProfile = {
          id: userId || effectiveUid || null,
          uid: userId || effectiveUid || null,
          username: fallbackUsername,
          displayName: fallbackDisplayName,
          bio: isOwner && typeof localAuth.bio === 'string' ? localAuth.bio : '',
          photoURL: isOwner ? (localAuth.photoURL || null) : null,
          isVerified: false,
          isCreator: false,
          canViewActivity: false,
          canViewAchievements: false,
          canViewTitles: false,
          canViewFollowersList: false,
          canViewFollowingList: false,
          canViewFriendsList: false,
        };

        if (get().requestSeq !== requestId) return;

        set((state) => {
          // Only the owner keeps a local shell (it comes from the signed-in
          // AuthContext identity). A visitor gets null + error so no fabricated
          // identity is rendered by any consumer.
          state.profile = isOwner ? fallbackProfile : null;
          state.loading = false;
          state.error = error?.message || 'Profile unavailable';
          state.errorCode = error?.code || 'profile/unknown';
          state.errorReason = error?.reason || null;
          state.errorRetryable = error?.retryable !== false;
          state.isOwner = isOwner;
          state.friendCount = null;
          state.balance = null;
          state.level = null;
          state.experience = null;
          state.levelInfo = null;
        });
      }
      })();

      _inFlightProfileKey = dedupeKey;
      _inFlightProfilePromise = runLoad;
      try {
        return await runLoad;
      } finally {
        if (_inFlightProfilePromise === runLoad) {
          _inFlightProfileKey = null;
          _inFlightProfilePromise = null;
        }
      }
    },
    
    /**
     * Refresh profile data
     * @param {string} userId - User ID to refresh
     * @param {string} currentUserId - Current logged in user ID
     */
    refreshProfile: async (userId, currentUserId) => {
      set((state) => {
        state.refreshKey += 1;
      });
      await get().loadProfile(userId, currentUserId, { force: true });
    },

    /**
     * Update user profile with optimistic state and validation
     * @param {string} userId - User ID
     * @param {Object} updates - Profile changes
     */
    updateProfile: async (userId, updates) => {
      if (!userId || !updates) return;
      const previousProfile = get().profile;

      // Optimistic update
      set((state) => {
        if (state.profile) {
          state.profile = {
            ...state.profile,
            ...updates,
            // A one-scope privacy change must not drop the other scopes from
            // the optimistic profile (a missing scope resolves as a default).
            ...(updates.privacy
              ? { privacy: { ...(state.profile.privacy || {}), ...updates.privacy } }
              : {}),
          };
        }
      });

      try {
        const userService = (await import('../services/userService.js')).getUserService();
        await userService.updateUserProfile(userId, updates);
        toast.success('Profile updated successfully!');
      } catch (error) {
        __log.error('❌ Update profile failed, rolling back:', error);
        set((state) => {
          state.profile = previousProfile;
          state.error = error.message;
        });
        toast.error(error.message || 'Failed to update profile');
        throw error;
      }
    },

    /**
     * Upload and update user avatar
     * @param {string} userId - User ID
     * @param {File|Blob} file - Avatar file
     */
    updateAvatar: async (userId, file) => {
      if (!userId || !file) return;
      const previousPhotoURL = get().profile?.photoURL;

      try {
        const userService = (await import('../services/userService.js')).getUserService();
        const uploadResult = await userService.uploadAvatar(userId, file);
        const newPhotoURL = uploadResult?.downloadURL || uploadResult?.photoURL || uploadResult?.url || uploadResult;

        set((state) => {
          if (state.profile && newPhotoURL) {
            state.profile.photoURL = newPhotoURL;
          }
        });
        const appCurrentUser = useAppStore.getState().currentUser;
        if (newPhotoURL && appCurrentUser && (appCurrentUser.uid === userId || appCurrentUser.id === userId)) {
          useAppStore.getState().setCurrentUser({ ...appCurrentUser, photoURL: newPhotoURL });
        }
        toast.success('Avatar updated successfully!');
        return newPhotoURL;
      } catch (error) {
        __log.error('❌ Update avatar failed:', error);
        set((state) => {
          if (state.profile) {
            state.profile.photoURL = previousPhotoURL;
          }
        });
        toast.error(error.message || 'Failed to upload avatar');
        throw error;
      }
    },

    /**
     * Load user posts
     * @param {string} userId - User ID
     * @param {Object} options - Query options
     */
    loadPosts: async (userId, options = {}) => {
      if (!userId) return;
      const viewerId = get().viewerUid || useAppStore.getState().currentUser?.uid || null;
      const inflightKey = `posts::${userId}::${viewerId || 'anon'}::${options.viewAs || 'default'}::${options.limit || 12}`;
      if (!options.force && _secondaryInflight.has(inflightKey)) {
        return _secondaryInflight.get(inflightKey);
      }

      const warmKeyViewer = viewerId || 'anon';
      const warmPostsSnapshot = !options.force && !options.viewAs
        ? readWarmProfilePosts(warmKeyViewer, userId)
        : null;
      const hasWarmPosts = Boolean(warmPostsSnapshot && Array.isArray(warmPostsSnapshot.posts));

      const __seq = get()._startLoad('posts');
      const warmPostsHydrated = hasWarmPosts
        ? countersManager.hydrateFromCache({
            items: warmPostsSnapshot.posts
              .filter((p) => p && !isPostExpired(p))
              .map((p) => ({ ...p, stats: { ...(p.stats || {}) } })),
            collection: 'posts',
            fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
            scope: 'stats',
          })
        : null;
      set((state) => {
        const sameTargetPostsAlreadyLoaded = Boolean(
          !options.force &&
          !options.viewAs &&
          state.profile &&
          (state.profile.id === userId || state.profile.uid === userId) &&
          Array.isArray(state.posts) &&
          state.posts.length > 0
        );
        if (hasWarmPosts && (!Array.isArray(state.posts) || state.posts.length === 0)) {
          state.posts = warmPostsHydrated;
          if (warmPostsSnapshot.postsCount !== null && warmPostsSnapshot.postsCount !== undefined) {
            state.postsCount = warmPostsSnapshot.postsCount;
          }
          if (warmPostsSnapshot.postsLikesCount !== null && warmPostsSnapshot.postsLikesCount !== undefined) {
            state.postsLikesCount = warmPostsSnapshot.postsLikesCount;
          }
          state.postsHasMore = Boolean(warmPostsSnapshot.hasMore);
          state.postsCursor = warmPostsSnapshot.nextCursor || null;
          state.postsLoading = false;
        } else if (!sameTargetPostsAlreadyLoaded) {
          state.postsLoading = true;
        }
        state.postsError = null;
      });

      const task = (async () => {
        try {
          const constrainAuthorIsPrivate = typeof options.constrainAuthorIsPrivate === 'boolean'
            ? options.constrainAuthorIsPrivate
            : !isApprovedFollowerView(get, userId, options);
          const queryOpts = {
            limit: options.limit || 12,
            viewerId,
            ...options,
            isFollowing: typeof options.isFollowing === 'boolean'
              ? options.isFollowing
              : get().followStatus?.isFollowing === true,
            isMutualFriend: typeof options.isMutualFriend === 'boolean'
              ? options.isMutualFriend
              : get().followStatus?.isMutualFriend === true,
            constrainAuthorIsPrivate,
            ...(options.force ? { cacheFirst: false, forceRefresh: true } : {}),
          };
          const firestoreService = await loadFirestoreService();
          const result = await withStoreTimeout(
            firestoreService.getPostsByUser(userId, queryOpts),
            12000,
            'posts'
          );

          let userPosts = result?.posts || [];
          try {
            if (typeof window !== 'undefined' && window.localStorage) {
              const localPosts = JSON.parse(localStorage.getItem(LOCAL_POSTS_KEY) || '[]');
              const localUserPosts = viewerId === userId && (!options.viewAs || options.viewAs === 'owner')
                ? localPosts.filter((p) => p && p.authorId === userId &&
                    p.isDeleted !== true && !isPostExpired(p) &&
                    p.status !== 'deleted' && p.status !== 'scheduled')
                : [];
              if (localUserPosts.length > 0) {
                const existingIds = new Set(userPosts.map(p => p.id));
                for (const lp of localUserPosts) {
                  if (!existingIds.has(lp.id)) {
                    userPosts.unshift(lp);
                    existingIds.add(lp.id);
                  }
                }
              }
            }
          } catch (e) {
            __log.warn('Local post merge into profile failed', e?.message);
          }

          // Overlay sharded counters before deriving any displayed total. The
          // stored `stats.likes` is seeded 0 and only the shard sum is live, so
          // a total computed before this step reads a fabricated zero.
          try {
            countersManager.seedFromItems?.(userPosts, {
              collection: 'posts',
              fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
            });
            userPosts = countersManager.hydrateFromCache({
              items: userPosts,
              collection: 'posts',
              fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
              scope: 'stats',
            });
          } catch (hydrateErr) {
            __log.warn('Profile post counter hydration skipped', hydrateErr?.message);
          }

          const livePosts = (userPosts || []).filter(
            (p) => p && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled'
          );
          const liveLoadedCount = livePosts.length;
          const activeProfile = get().profile;
          const previousPostsCount = get().postsCount;
          const previousLikesCount = get().postsLikesCount;
          const rawProfilePostCount = Number(activeProfile?.postCount ?? activeProfile?.postsCount);
          const profilePostCount = Number.isFinite(rawProfilePostCount) && rawProfilePostCount >= 0
            ? rawProfilePostCount
            : null;
          const profileMetrics =
            activeProfile && (activeProfile.id === userId || activeProfile.uid === userId)
              ? activeProfile.metrics
              : undefined;
          const rawMetricLikes = Number(profileMetrics?.likesCount ?? profileMetrics?.totalLikes);
          const metricLikes = Number.isFinite(rawMetricLikes) && rawMetricLikes >= 0 ? rawMetricLikes : null;

          let nextPostsCount = null;
          if (result && result.hasMore === false) {
            // When all pages are loaded (including 0 posts), the loaded count is exact.
            nextPostsCount = liveLoadedCount;
          } else {
            const knownPosts = [profilePostCount, previousPostsCount, liveLoadedCount > 0 ? liveLoadedCount : null]
              .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
            nextPostsCount = knownPosts.length > 0 ? Math.max(...knownPosts) : null;
          }

          const loadedLikesTotal = livePosts.reduce((sum, p) => {
            const statsLikes = Number(p?.stats?.likes);
            const fallbackLikes = Number(p?.likes ?? p?.likesCount ?? 0);
            const likes = Number.isFinite(statsLikes) ? statsLikes : fallbackLikes;
            return sum + (Number.isFinite(likes) && likes > 0 ? likes : 0);
          }, 0);
          let nextLikesCount = null;
          if (result && result.hasMore === false) {
            nextLikesCount = loadedLikesTotal;
          } else {
            const knownLikes = [previousLikesCount, metricLikes, loadedLikesTotal > 0 ? loadedLikesTotal : null]
              .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
            nextLikesCount = knownLikes.length > 0 ? Math.max(...knownLikes) : null;
          }

          // A missing aggregate must never erase a real cached count. Keep the
          // last known value in state and in both caches until a refinement
          // arrives.
          const resolvedPostsCount = nextPostsCount ?? previousPostsCount ?? null;
          const resolvedLikesCount = nextLikesCount ?? previousLikesCount ?? null;

          if (!get()._isLoadCurrent('posts', __seq)) return;
          set((state) => {
            state.posts = userPosts;
            if (resolvedPostsCount !== null) {
              state.postsCount = resolvedPostsCount;
              if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
                const existingCount = Number(state.profile.postCount);
                if (!result?.hasMore || !Number.isFinite(existingCount) || resolvedPostsCount > existingCount) {
                  state.profile.postCount = resolvedPostsCount;
                }
              }
            }
            if (typeof resolvedLikesCount === 'number' && Number.isFinite(resolvedLikesCount)) {
              state.postsLikesCount = resolvedLikesCount;
              if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
                state.profile.likesReceived = resolvedLikesCount;
              }
            }
            state.postsLoading = false;
            state.postsHasMore = result.hasMore || false;
            state.postsCursor = result.nextCursor || null;
            state.postsViewAs = options.viewAs || null;
            state.postsError = null;
          });
          syncActiveSwrCache(userId, {
            posts: userPosts,
            postsCount: resolvedPostsCount,
            postsLikesCount: resolvedLikesCount,
            postsHasMore: result?.hasMore || false,
            postsCursor: result?.nextCursor || null,
          });
          if (!options.viewAs) {
            writeWarmProfilePosts(warmKeyViewer, userId, {
              posts: userPosts,
              postsCount: resolvedPostsCount,
              postsLikesCount: resolvedLikesCount,
              hasMore: result?.hasMore || false,
              nextCursor: result?.nextCursor || null,
            });
          }
          if (viewerId && userId === viewerId && (!options.viewAs || options.viewAs === 'owner')) {
            const warmCountPatch = {};
            if (resolvedPostsCount !== null) {
              warmCountPatch.postCount = resolvedPostsCount;
              warmCountPatch.postsCount = resolvedPostsCount;
            }
            if (typeof resolvedLikesCount === 'number' && Number.isFinite(resolvedLikesCount)) {
              warmCountPatch.likesReceived = resolvedLikesCount;
              warmCountPatch.postsLikesCount = resolvedLikesCount;
            }
            if (Object.keys(warmCountPatch).length > 0) {
              patchWarmProfile(userId, warmCountPatch);
            }
          }

          // Lifetime aggregates are refinements, not prerequisites for the
          // first page. Resolve them after the grid has painted so a slow
          // 250-document aggregate never holds the profile skeleton open.
          if (result?.hasMore !== false && typeof firestoreService.getUserTotalPostLikes === 'function') {
            firestoreService
              .getUserTotalPostLikes(userId, {
                ...queryOpts,
                // The page limit is a grid concern; the lifetime sample must
                // use its own bounded maximum or every author with more than
                // one page is reported as an unavailable total.
                limit: 250,
                minimumExpected: loadedLikesTotal,
                profileMetrics,
                postsCount: resolvedPostsCount,
              })
              .then((aggregatedLikes) => {
                if (!get()._isLoadCurrent('posts', __seq)) return;
                if (typeof aggregatedLikes !== 'number' || !Number.isFinite(aggregatedLikes)) return;
                const latest = get();
                const refinedLikes = Math.max(aggregatedLikes, loadedLikesTotal);
                set((state) => {
                  state.postsLikesCount = refinedLikes;
                  if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
                    state.profile.likesReceived = refinedLikes;
                  }
                });
                syncActiveSwrCache(userId, {
                  posts: latest.posts,
                  postsLikesCount: refinedLikes,
                });
                if (!options.viewAs) {
                  writeWarmProfilePosts(warmKeyViewer, userId, {
                    posts: latest.posts,
                    postsCount: latest.postsCount,
                    postsLikesCount: refinedLikes,
                    hasMore: latest.postsHasMore,
                    nextCursor: latest.postsCursor,
                  });
                }
                if (viewerId && userId === viewerId && (!options.viewAs || options.viewAs === 'owner')) {
                  patchWarmProfile(userId, { likesReceived: refinedLikes, postsLikesCount: refinedLikes });
                }
              })
              .catch((likesErr) => __log.warn('Lifetime post likes refinement skipped', likesErr?.message));
          }
          // A stored count that is missing or no larger than the page already
          // loaded is stale; ask the server for the authoritative total. A
          // larger stored count is already ahead of the page and needs no read.
          const needsAuthoritativePostCount = profilePostCount === null
            || profilePostCount <= liveLoadedCount;
          if (result?.hasMore !== false && needsAuthoritativePostCount
            && typeof firestoreService.getUserPostsCount === 'function') {
            firestoreService
              .getUserPostsCount(userId, queryOpts)
              .then((counted) => {
                if (!get()._isLoadCurrent('posts', __seq)) return;
                if (typeof counted !== 'number' || !Number.isFinite(counted)) return;
                const latest = get();
                const refinedPosts = Math.max(counted, latest.postsCount ?? 0, liveLoadedCount);
                set((state) => {
                  state.postsCount = refinedPosts;
                  if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
                    state.profile.postCount = refinedPosts;
                  }
                });
                syncActiveSwrCache(userId, {
                  posts: latest.posts,
                  postsCount: refinedPosts,
                });
                if (!options.viewAs) {
                  writeWarmProfilePosts(warmKeyViewer, userId, {
                    posts: latest.posts,
                    postsCount: refinedPosts,
                    postsLikesCount: latest.postsLikesCount,
                    hasMore: latest.postsHasMore,
                    nextCursor: latest.postsCursor,
                  });
                }
              })
              .catch((countErr) => __log.warn('Lifetime post count refinement skipped', countErr?.message));
          }
        } catch (error) {
          __log.error('❌ Load posts failed:', error);
          if (!get()._isLoadCurrent('posts', __seq)) return;
          set((state) => {
            state.postsLoading = false;
            if (!Array.isArray(state.posts) || state.posts.length === 0) {
              state.postsError = error.message || 'Failed to load posts';
            }
          });
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) {
            _secondaryInflight.delete(inflightKey);
          }
        }
      })();

      _secondaryInflight.set(inflightKey, task);
      return task;
    },
    
    /**
     * Load more posts (pagination)
     * @param {string} userId - User ID
     */
    loadMorePosts: async (userId) => {
      const { postsCursor, postsHasMore, postsLoading } = get();
      
      if (!postsHasMore || postsLoading || !postsCursor) return;

      const __seq = get()._startLoad('posts');
      set((state) => {
        state.postsLoading = true;
      });

      try {
        const fsSvc = (await import('../services/firestoreService.js')).firestoreService;

        const postsViewAs = get().postsViewAs || null;
        const isFollowing = postsViewAs
          ? postsViewAs === 'follower' || postsViewAs === 'connection'
          : get().followStatus?.isFollowing === true;
        const isMutualFriend = postsViewAs
          ? postsViewAs === 'connection'
          : get().followStatus?.isMutualFriend === true;
        const result = await fsSvc.getPostsByUser(userId, {
          limit: 12,
          cursor: postsCursor,
          viewerId: get().viewerUid || useAppStore.getState().currentUser?.uid || null,
          ...(postsViewAs ? { viewAs: postsViewAs } : {}),
          isFollowing,
          isMutualFriend,
          constrainAuthorIsPrivate: postsViewAs
            ? !isFollowing
            : !isApprovedFollowerView(get, userId, {}),
        });

        if (!get()._isLoadCurrent('posts', __seq)) return;
        set((state) => {
          // Drop ids already in the feed: a post created between pages can
          // reappear on the next cursor page and would otherwise duplicate.
          const seen = new Set(state.posts.map((p) => p.id));
          const fresh = (result.posts || []).filter(
            (p) => p && !seen.has(p.id) && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled'
          );
          state.posts = [...state.posts, ...fresh];
          const livePosts = state.posts.filter(
            (p) => p && p.isDeleted !== true && p.status !== 'deleted' && p.status !== 'scheduled'
          );
          const liveCount = livePosts.length;
          if (state.postsCount !== null || (!result.hasMore && liveCount > 0)) {
            const reconciled = Math.max(state.postsCount || 0, liveCount);
            state.postsCount = reconciled;
            if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
              const existingCount = Number(state.profile.postCount);
              if (!Number.isFinite(existingCount) || reconciled > existingCount) {
                state.profile.postCount = reconciled;
              }
            }
          }
          if (!result.hasMore) {
            // `stats.likes` is the sharded-overlay field; a legacy top-level
            // `likes` may still hold the create-time 0 and must not win.
            const fullLikesTotal = livePosts.reduce((sum, p) => {
              const statsLikes = Number(p?.stats?.likes);
              const fallbackLikes = Number(p?.likes ?? p?.likesCount ?? 0);
              const likes = Number.isFinite(statsLikes) ? statsLikes : fallbackLikes;
              return sum + (Number.isFinite(likes) && likes > 0 ? likes : 0);
            }, 0);
            const reconciledLikes = Math.max(fullLikesTotal, state.postsLikesCount || 0);
            state.postsLikesCount = reconciledLikes;
            if (state.profile && (state.profile.id === userId || state.profile.uid === userId)) {
              state.profile.likesReceived = reconciledLikes;
            }
          }
          state.postsLoading = false;
          state.postsHasMore = result.hasMore || false;
          state.postsCursor = result.nextCursor || null;
          state.postsError = null;
        });
        const viewerNow = get().viewerUid || useAppStore.getState().currentUser?.uid || null;
        const updatedState = get();
        syncActiveSwrCache(userId, {
          posts: updatedState.posts,
          postsCount: updatedState.postsCount,
          postsLikesCount: updatedState.postsLikesCount,
          postsHasMore: updatedState.postsHasMore,
          postsCursor: updatedState.postsCursor,
        });
        writeWarmProfilePosts(viewerNow || 'anon', userId, {
          posts: updatedState.posts,
          postsCount: updatedState.postsCount,
          postsLikesCount: updatedState.postsLikesCount,
          hasMore: updatedState.postsHasMore,
          nextCursor: updatedState.postsCursor,
        });
        if (viewerNow && userId === viewerNow && !result.hasMore) {
          patchWarmProfile(userId, {
            ...(typeof updatedState.postsCount === 'number' ? { postCount: updatedState.postsCount, postsCount: updatedState.postsCount } : {}),
            ...(typeof updatedState.postsLikesCount === 'number' ? { likesReceived: updatedState.postsLikesCount, postsLikesCount: updatedState.postsLikesCount } : {}),
          });
        }
      } catch (error) {
        __log.error('❌ Load more posts failed:', error);
        if (!get()._isLoadCurrent('posts', __seq)) return;
        set((state) => {
          state.postsLoading = false;
          state.postsError = error.message || 'Failed to load more posts';
        });
      }
    },
    
    /**
     * Load user highlights
     * @param {string} userId - User ID
     */
    loadHighlights: async (userId) => {
      if (!userId) return;
      const inflightKey = `highlights::${userId}`;
      if (_secondaryInflight.has(inflightKey)) return _secondaryInflight.get(inflightKey);
      const __seq = get()._startLoad('highlights');
      set((state) => {
        state.highlightsLoading = true;
        state.highlightsError = null;
      });

      const task = (async () => {
        try {
          const storyService = await loadStoryService();
          const highlightsRes = await withStoreTimeout(storyService.getHighlights(userId), 6000, 'highlights');
          const highlights = Array.isArray(highlightsRes)
            ? highlightsRes
            : (Array.isArray(highlightsRes?.highlights) ? highlightsRes.highlights : []);

          if (!get()._isLoadCurrent('highlights', __seq)) return;
          set((state) => {
            state.highlights = highlights;
            state.highlightsLoading = false;
          });
          syncActiveSwrCache(userId, { highlights });
        } catch (error) {
          __log.error('❌ Load highlights failed:', error);
          if (!get()._isLoadCurrent('highlights', __seq)) return;
          set((state) => {
            state.highlightsLoading = false;
            state.highlightsError = error.message || 'Failed to load highlights';
          });
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) _secondaryInflight.delete(inflightKey);
        }
      })();
      _secondaryInflight.set(inflightKey, task);
      return task;
    },

    /**
     * Load user saved posts
     * @param {string} userId - User ID
     */
    loadSavedPosts: async (userId) => {
      if (!userId) return;
      const inflightKey = `saved::${userId}`;
      if (_secondaryInflight.has(inflightKey)) return _secondaryInflight.get(inflightKey);
      const __seq = get()._startLoad('saved');
      set((state) => {
        state.savedLoading = true;
        state.savedError = null;
      });
      const task = (async () => {
        try {
          const { getFirestoreService } = await import('../services/firestoreService.js');
          const res = await withStoreTimeout(getFirestoreService().getSavedPosts(userId), 6000, 'saved posts');
          const posts = Array.isArray(res) ? res : res?.posts || [];
          if (!get()._isLoadCurrent('saved', __seq)) return;
          set((state) => {
            state.savedPosts = posts;
            state.savedLoading = false;
          });
        } catch (error) {
          __log.error('❌ Load saved posts failed:', error);
          if (!get()._isLoadCurrent('saved', __seq)) return;
          set((state) => {
            state.savedLoading = false;
            state.savedError = error.message || 'Failed to load saved posts';
          });
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) _secondaryInflight.delete(inflightKey);
        }
      })();
      _secondaryInflight.set(inflightKey, task);
      return task;
    },

    /**
     * Load public posts where the profile owner is tagged or collaborated
     * @param {string} userId - Profile user ID
     * @param {Object} [options]
     */
    loadTaggedPosts: async (userId, options = {}) => {
      if (!userId) return [];
      const limitCount = options.limit || 24;
      const inflightKey = `tagged::${userId}::${limitCount}`;
      if (!options.force && _secondaryInflight.has(inflightKey)) {
        return _secondaryInflight.get(inflightKey);
      }
      const __seq = get()._startLoad('tagged');
      set((state) => {
        state.taggedLoading = true;
        state.taggedError = null;
      });
      const task = (async () => {
        try {
          const { getFirestoreService } = await import('../services/firestoreService.js');
          const res = await withStoreTimeout(
            getFirestoreService().getTaggedPostsByUser(userId, {
              limit: limitCount,
              viewerId: options.viewerId ?? get().viewerUid ?? useAppStore.getState().currentUser?.uid ?? null,
              forceRefresh: Boolean(options.force),
            }),
            6000,
            'tagged posts'
          );
          const posts = Array.isArray(res) ? res : res?.posts || [];
          if (!get()._isLoadCurrent('tagged', __seq)) return posts;
          set((state) => {
            state.taggedPosts = posts;
            state.taggedLoading = false;
          });
          syncActiveSwrCache(userId, { taggedPosts: posts });
          return posts;
        } catch (error) {
          __log.error('❌ Load tagged posts failed:', error);
          if (!get()._isLoadCurrent('tagged', __seq)) return [];
          set((state) => {
            state.taggedLoading = false;
            state.taggedError = error.message || 'Failed to load tagged posts';
          });
          return [];
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) _secondaryInflight.delete(inflightKey);
        }
      })();
      _secondaryInflight.set(inflightKey, task);
      return task;
    },

    /**
     * Load creator shop items
     * @param {string} [userId] - Creator user ID
     */
    loadShopItems: async (userId) => {
      if (!userId) return [];
      const inflightKey = `shop::${userId}`;
      if (_secondaryInflight.has(inflightKey)) return _secondaryInflight.get(inflightKey);
      const __seq = get()._startLoad('shop');
      set((state) => {
        state.shopLoading = true;
        state.shopError = null;
      });
      const task = (async () => {
        try {
          const viewerUid = get().viewerUid || useAppStore.getState().currentUser?.uid || null;
          const { marketplaceService } = await import('../services/marketplaceService.js');
          const items = await withStoreTimeout(
            marketplaceService.getProducts('All', viewerUid, { creatorId: userId }),
            10000,
            'Load shop items'
          );
          if (!get()._isLoadCurrent('shop', __seq)) return [];
          const list = Array.isArray(items) ? items : [];
          set((state) => {
            state.shopItems = list;
            state.shopLoading = false;
          });
          return list;
        } catch (error) {
          __log.error('❌ Load shop items failed:', error);
          if (!get()._isLoadCurrent('shop', __seq)) return [];
          set((state) => {
            state.shopLoading = false;
            state.shopError = error?.message || 'Failed to load shop items';
          });
          return [];
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) _secondaryInflight.delete(inflightKey);
        }
      })();
      _secondaryInflight.set(inflightKey, task);
      return task;
    },
    
    /**
     * Load user stories
     * @param {string} userId - User ID
     */
    loadStories: async (userId) => {
      if (!userId) return;
      const inflightKey = `stories::${userId}`;
      if (_secondaryInflight.has(inflightKey)) return _secondaryInflight.get(inflightKey);
      const __seq = get()._startLoad('stories');
      set((state) => {
        state.storiesLoading = true;
        state.storiesError = null;
      });

      const task = (async () => {
        try {
          const storyService = await loadStoryService();
          const viewerUid = get().viewerUid || useAppStore.getState().currentUser?.uid || null;
          const storiesRes = await withStoreTimeout(
            typeof storyService.getUserStories === 'function'
              ? storyService.getUserStories(userId, viewerUid ? { viewerId: viewerUid } : {})
              : storyService.getStoriesFeed(userId, {}),
            12000,
            'stories'
          );

          const rawList = Array.isArray(storiesRes)
            ? storiesRes
            : Array.isArray(storiesRes?.stories)
              ? storiesRes.stories
              : Array.isArray(storiesRes?.groups)
                ? storiesRes.groups.flatMap((g) => (Array.isArray(g?.stories) ? g.stories : [g]))
                : [];

          const userStories = rawList.filter(
            (s) => s && (
              s.userId === userId ||
              s.authorId === userId ||
              s.ownerId === userId ||
              s.uid === userId
            )
          );

          if (!get()._isLoadCurrent('stories', __seq)) return;
          set((state) => {
            state.stories = userStories;
            state.storiesLoading = false;
          });
          syncActiveSwrCache(userId, { stories: userStories });
        } catch (error) {
          __log.error('❌ Load stories failed:', error);
          if (!get()._isLoadCurrent('stories', __seq)) return;
          set((state) => {
            state.storiesLoading = false;
            state.storiesError = error.message || 'Failed to load stories';
          });
        } finally {
          if (_secondaryInflight.get(inflightKey) === task) _secondaryInflight.delete(inflightKey);
        }
      })();
      _secondaryInflight.set(inflightKey, task);
      return task;
    },
    
    /**
     * Load user level
     * @param {string} userId - User ID
     */
    loadLevel: async (userId) => {
      if (!userId) return;
      const __seq = get()._startLoad('level');      
      set((state) => {
        state.levelLoading = true;
      });
      
      try {
        const monetizationService = (await import('../services/monetizationService.js')).getMonetizationService();
        const levelData = await monetizationService.getUserLevel(userId);
        
        if (!get()._isLoadCurrent('level', __seq)) return;
        set((state) => {
          // Absent progression data stays null (honest unavailable state); a
          // fabricated `|| 1` here would mis-state standing through
          // ProfileMyScreen's creator gate.
          state.level = levelData?.level ?? null;
          state.experience = levelData?.experience ?? null;
          state.levelInfo = levelData ?? null;
          state.levelLoading = false;
        });
      } catch (error) {
        __log.error('❌ Load level failed:', error);
        if (!get()._isLoadCurrent('level', __seq)) return;
        set((state) => {
          state.levelLoading = false;
        });
      }
    },
    
    /**
     * Load user balance
     * @param {string} userId - User ID
     */
    loadBalance: async (userId) => {
      if (!userId) return;
      const __seq = get()._startLoad('balance');      
      set((state) => {
        state.balanceLoading = true;
      });
      
      try {
        const monetizationService = (await import('../services/monetizationService.js')).getMonetizationService();
        const balanceData = await monetizationService.getBalance(userId);
        
        if (!get()._isLoadCurrent('balance', __seq)) return;
        set((state) => {
          // `getBalance` returns a number (or null when unknown); never coerce
          // an unknown balance to 0.
          state.balance = typeof balanceData === 'number' ? balanceData : null;
          state.balanceLoading = false;
        });
      } catch (error) {
        __log.error('❌ Load balance failed:', error);
        if (!get()._isLoadCurrent('balance', __seq)) return;
        set((state) => {
          state.balanceLoading = false;
        });
      }
    },
    
    /**
     * Load user position
     * @param {string} userId - User ID
     */
    loadPosition: async (userId) => {
      if (!userId) return;
      const __seq = get()._startLoad('position');      
      set((state) => {
        state.positionLoading = true;
      });
      
      try {
        const monetizationService = (await import('../services/monetizationService.js')).getMonetizationService();
        const positionData = await monetizationService.getUserPosition(userId);
        
        if (!get()._isLoadCurrent('position', __seq)) return;
        set((state) => {
          state.position = positionData;
          state.positionLoading = false;
        });
      } catch (error) {
        __log.error('❌ Load position failed:', error);
        if (!get()._isLoadCurrent('position', __seq)) return;
        set((state) => {
          state.positionLoading = false;
        });
      }
    },
    
    /**
     * Load follow status
     * @param {string} followerId - Follower user ID
     * @param {string} followingId - Following user ID
     */
    loadFollowStatus: async (followerId, followingId) => {
      if (!followerId || !followingId) return;
      const __seq = get()._startLoad('followStatus');
      
      try {
        const userService = (await import('../services/userService.js')).getUserService();
        const followStatus = await userService.getFollowStatus(followerId, followingId, { includeReverse: true });
        if (!get()._isLoadCurrent('followStatus', __seq)) return;
        set((state) => {
          state.followStatus = followStatus;
          state.followStatusTargetId = followingId;
        });
      } catch (error) {
        __log.error('❌ Load follow status failed:', error);
      }
    },
    
    /**
     * Load mutual friends
     * @param {string} userId - Current user ID
     * @param {string} otherUserId - Other user ID
     */
    loadMutualFriends: async (userId, otherUserId) => {
      if (!userId || !otherUserId) return;
      const __seq = get()._startLoad('mutualFriends');
      
      set((state) => {
        state.mutualFriendsLoading = true;
        // A fresh fetch invalidates the prior result until it resolves.
        state.mutualFriendsResolved = false;
      });
      
      try {
        const userService = await loadUserService();
        const result = await userService.getMutualFriends(userId, otherUserId);
        if (!get()._isLoadCurrent('mutualFriends', __seq)) return;
        if (result?.success === false || result?.permissionDenied) {
          // A denied/hidden friends-list scope is not "no mutual friends".
          set((state) => {
            state.mutualFriends = [];
            state.mutualFriendsTotal = 0;
            state.mutualFriendsTruncated = false;
            state.mutualFriendsResolved = false;
            state.mutualFriendsLoading = false;
          });
          return;
        }
        set((state) => {
          state.mutualFriends = Array.isArray(result?.mutualFriends) ? result.mutualFriends : [];
          state.mutualFriendsTotal = Number.isFinite(result?.totalCount)
            ? result.totalCount
            : state.mutualFriends.length;
          state.mutualFriendsTruncated = result?.truncated === true;
          state.mutualFriendsResolved = true;
          state.mutualFriendsLoading = false;
        });
      } catch (error) {
        __log.error('❌ Load mutual friends failed:', error);
        if (!get()._isLoadCurrent('mutualFriends', __seq)) return;
        // Leave `mutualFriendsResolved` false so the card stays hidden rather
        // than claiming a measured "No mutual friends".
        set((state) => {
          state.mutualFriendsLoading = false;
        });
      }
    },
    
    /**
     * Follow a user with optimistic update
     * @param {string} followerId - Follower user ID
     * @param {string} followingId - Following user ID
     */
    follow: async (followerId, followingId) => {
      if (!followerId || !followingId) return { success: false };
      const pairKey = `${followerId}_${followingId}`;
      // Idempotent & concurrency-safe: coalesce per-pair double-taps without blocking
      // independent rows in ConnectionsScreen.
      if (_inFlightFollowTargets.has(pairKey)) return { success: false };
      if (get().followStatusTargetId === followingId && get().followStatus?.isFollowing === true) {
        return { success: true, alreadyFollowing: true };
      }

      const activeProfileId = get().profile?.uid || get().profile?.id;
      const isCurrentProfileTarget = activeProfileId === followingId || (!activeProfileId && (!get().followStatusTargetId || get().followStatusTargetId === followingId));
      const previousFollowStatus = (get().followStatusTargetId === followingId || !get().followStatusTargetId) ? get().followStatus : null;
      const previousFollowerCount = isCurrentProfileTarget ? (get().profile?.followerCount ?? null) : null;
      const previousProfileFriendCount = isCurrentProfileTarget ? (get().profile?.friendCount ?? null) : null;
      const previousStoreFriendCount = isCurrentProfileTarget ? (get().friendCount ?? null) : null;

      const expectPrivateRequest = Boolean(isCurrentProfileTarget && get().profile?.isPrivate === true);

      _inFlightFollowTargets.add(pairKey);
      set((state) => {
        state.followLoading = true;
        if (isCurrentProfileTarget) {
          state.followStatusTargetId = followingId;
          const isFollower = Boolean(state.followStatus?.isFollower);
          const wasMutual = Boolean(state.followStatus?.isMutualFriend);
          if (expectPrivateRequest) {
            state.followStatus = {
              ...state.followStatus,
              isFollowing: false,
              isMutualFriend: false,
              requestStatus: 'pending',
            };
          } else {
            state.followStatus = {
              ...state.followStatus,
              isFollowing: true,
              isMutualFriend: isFollower,
              requestStatus: null,
            };
            if (state.profile && typeof state.profile.followerCount === 'number' && Number.isFinite(state.profile.followerCount)) {
              state.profile.followerCount += 1;
            }
            if (isFollower && !wasMutual) {
              if (state.profile && typeof state.profile.friendCount === 'number' && Number.isFinite(state.profile.friendCount)) {
                state.profile.friendCount += 1;
              }
              if (typeof state.friendCount === 'number' && Number.isFinite(state.friendCount)) {
                state.friendCount += 1;
              }
            }
          }
        }
      });
      
      try {
        const userService = (await import('../services/userService.js')).getUserService();
        const result = await userService.followUser(followerId, followingId);
        if (result?.requested || result?.requestStatus === 'pending') {
          _inFlightFollowTargets.delete(pairKey);
          set((state) => {
            state.followLoading = _inFlightFollowTargets.size > 0;
            if (state.followStatusTargetId === followingId) {
              state.followStatus = {
                ...state.followStatus,
                isFollowing: false,
                isMutualFriend: false,
                requestStatus: 'pending',
              };
            }
            if ((state.profile?.uid || state.profile?.id) === followingId || (state.profile && !(state.profile.uid || state.profile.id) && state.followStatusTargetId === followingId)) {
              state.profile.followerCount = previousFollowerCount;
              if (previousProfileFriendCount !== null) state.profile.friendCount = previousProfileFriendCount;
            }
            if (isCurrentProfileTarget && previousStoreFriendCount !== null) {
              state.friendCount = previousStoreFriendCount;
            }
          });
          patchSwrAfterFollowMutation(followerId, followingId, {
            isFollowing: false,
            requestStatus: 'pending',
          });
          patchWarmConnectionsFollow(followerId, followingId, {
            isFollowing: false,
            isMutualFriend: false,
            requestStatus: 'pending',
          });
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
              detail: {
                targetUserId: followingId,
                followState: 'requested',
                isFollower: Boolean(get().followStatus?.isFollower),
              },
            }));
          }
          toast.success('Follow request sent');
          return { success: true, requested: true, requestStatus: 'pending' };
        }

        const becameMutual = Boolean(
          !result?.alreadyFollowing &&
          get().followStatusTargetId === followingId &&
          get().followStatus?.isFollower
        );
        _inFlightFollowTargets.delete(pairKey);
        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
          if (state.followStatusTargetId === followingId) {
            const isFollower = Boolean(state.followStatus?.isFollower);
            state.followStatus = {
              ...state.followStatus,
              isFollowing: true,
              isMutualFriend: isFollower,
              requestStatus: null,
            };
          }
          // The edge already existed: the server changed nothing, so the
          // optimistic +1 must be rolled back or the displayed count drifts
          // by one on every stale tap (the shard is correct, the number is not).
          if (result?.alreadyFollowing) {
            if (isCurrentProfileTarget) {
              if (previousFollowerCount !== null) state.profile.followerCount = previousFollowerCount;
              if (previousProfileFriendCount !== null) state.profile.friendCount = previousProfileFriendCount;
              if (previousStoreFriendCount !== null) state.friendCount = previousStoreFriendCount;
            }
            if (state.followStatusTargetId === followingId) {
              // `alreadyFollowing` means the edge exists even if the previous
              // local snapshot said it did not (a legacy edge at a non-pair id).
              // Keep the real state; only the optimistic counter is rolled back.
              state.followStatus = {
                ...(previousFollowStatus || state.followStatus),
                isFollowing: true,
                isMutualFriend: Boolean(previousFollowStatus?.isFollower ?? state.followStatus?.isFollower),
                requestStatus: null,
              };
            }
          }
        });
        const followerDelta = result?.alreadyFollowing ? 0 : 1;
        const followingDelta = result?.alreadyFollowing ? 0 : 1;
        const friendDelta = becameMutual ? 1 : 0;
        patchSwrAfterFollowMutation(followerId, followingId, {
          isFollowing: true,
          requestStatus: null,
          followerDelta,
          followingDelta,
          friendDelta,
        });
        if (followerDelta > 0) {
          patchWarmProfile(followingId, (prev) => ({
            followerCount: Math.max(0, Number(prev?.followerCount || 0) + followerDelta),
          }));
          patchWarmProfile(followerId, (prev) => ({
            followingCount: Math.max(0, Number(prev?.followingCount || 0) + followingDelta),
          }));
        }
        patchWarmConnectionsFollow(followerId, followingId, {
          isFollowing: true,
          requestStatus: null,
          ...(becameMutual ? { isMutualFriend: true } : {}),
        });
        
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: {
              targetUserId: followingId,
              followState: 'following',
              isFollower: Boolean(get().followStatus?.isFollower),
            },
          }));
        }
        toast.success('Following!');
        return { success: true, requested: false, requestStatus: null };
      } catch (error) {
        __log.error('❌ Follow failed:', error);
        _inFlightFollowTargets.delete(pairKey);
        
        // Rollback to the captured snapshot.
        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
          if (state.followStatusTargetId === followingId) {
            state.followStatus = previousFollowStatus;
          }
          if ((state.profile?.uid || state.profile?.id) === followingId || (state.profile && !(state.profile.uid || state.profile.id) && state.followStatusTargetId === followingId)) {
            state.profile.followerCount = previousFollowerCount;
            if (previousProfileFriendCount !== null) state.profile.friendCount = previousProfileFriendCount;
          }
          if (isCurrentProfileTarget && previousStoreFriendCount !== null) {
            state.friendCount = previousStoreFriendCount;
          }
        });
        
        const errMsg = typeof error?.message === 'string' && error.message && !/permission|insufficient|firestore/i.test(error.message)
          ? error.message
          : 'Failed to follow user';
        toast.error(errMsg);
        return { success: false, error };
      }
    },
    
    /**
     * Unfollow a user with optimistic update
     * @param {string} followerId - Follower user ID
     * @param {string} followingId - Following user ID
     */
    unfollow: async (followerId, followingId) => {
      if (!followerId || !followingId) return { success: false };
      const pairKey = `${followerId}_${followingId}`;
      if (_inFlightFollowTargets.has(pairKey)) return { success: false };
      // Idempotent: a double-tap while not following must not decrement the
      // optimistic counter a second time.
      if (get().followStatusTargetId === followingId && get().followStatus?.isFollowing === false) {
        return { success: true, alreadyNotFollowing: true };
      }
      
      // Store previous state for rollback. Immer copy-on-writes the draft, so
      // the reference is not mutated by the optimistic `set`.
      const isCurrentProfileTarget = (get().profile?.uid || get().profile?.id) === followingId;
      const previousFollowStatus = get().followStatusTargetId === followingId ? get().followStatus : null;
      const previousFollowerCount = isCurrentProfileTarget ? (get().profile?.followerCount ?? null) : null;
      const previousProfileFriendCount = isCurrentProfileTarget ? (get().profile?.friendCount ?? null) : null;
      const previousStoreFriendCount = isCurrentProfileTarget ? (get().friendCount ?? null) : null;
      const wasMutual = Boolean(
        previousFollowStatus?.isMutualFriend ||
        (previousFollowStatus?.isFollowing && previousFollowStatus?.isFollower)
      );

      _inFlightFollowTargets.add(pairKey);
      set((state) => {
        state.followLoading = true;
        if (isCurrentProfileTarget) {
          state.followStatusTargetId = followingId;
          state.followStatus = {
            ...state.followStatus,
            isFollowing: false,
            isMutualFriend: false,
            requestStatus: null,
          };
          if (typeof state.profile.followerCount === 'number' && Number.isFinite(state.profile.followerCount)) {
            state.profile.followerCount = Math.max(0, state.profile.followerCount - 1);
          }
          if (wasMutual) {
            if (typeof state.profile.friendCount === 'number' && Number.isFinite(state.profile.friendCount)) {
              state.profile.friendCount = Math.max(0, state.profile.friendCount - 1);
            }
            if (typeof state.friendCount === 'number' && Number.isFinite(state.friendCount)) {
              state.friendCount = Math.max(0, state.friendCount - 1);
            }
          }
        }
      });
      
      try {
        const userService = (await import('../services/userService.js')).getUserService();
        const unfollowResult = await userService.unfollowUser(followerId, followingId);
        _inFlightFollowTargets.delete(pairKey);

        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
          if (state.followStatusTargetId === followingId) {
            state.followStatus = {
              ...state.followStatus,
              isFollowing: false,
              isMutualFriend: false,
              requestStatus: null,
            };
          }
          // No edge existed, so the server decremented nothing: restore the
          // optimistic -1 instead of leaving a phantom drop on screen.
          if (unfollowResult?.alreadyNotFollowing) {
            if (isCurrentProfileTarget) {
              if (previousFollowerCount !== null) state.profile.followerCount = previousFollowerCount;
              if (previousProfileFriendCount !== null) state.profile.friendCount = previousProfileFriendCount;
              if (previousStoreFriendCount !== null) state.friendCount = previousStoreFriendCount;
            }
            if (state.followStatusTargetId === followingId && previousFollowStatus) {
              state.followStatus = previousFollowStatus;
            }
          }
        });
        const followerDelta = unfollowResult?.alreadyNotFollowing ? 0 : -1;
        const followingDelta = unfollowResult?.alreadyNotFollowing ? 0 : -1;
        const friendDelta = !unfollowResult?.alreadyNotFollowing && wasMutual ? -1 : 0;
        patchSwrAfterFollowMutation(followerId, followingId, {
          isFollowing: false,
          requestStatus: null,
          followerDelta,
          followingDelta,
          friendDelta,
        });
        if (followerDelta < 0) {
          patchWarmProfile(followingId, (prev) => ({
            followerCount: Math.max(0, Number(prev?.followerCount || 0) + followerDelta),
          }));
          patchWarmProfile(followerId, (prev) => ({
            followingCount: Math.max(0, Number(prev?.followingCount || 0) + followingDelta),
          }));
        }
        patchWarmConnectionsFollow(followerId, followingId, {
          isFollowing: false,
          isMutualFriend: false,
          requestStatus: null,
        });
        
        if (typeof window !== 'undefined') {
          const isFollower = Boolean(get().followStatus?.isFollower);
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: {
              targetUserId: followingId,
              followState: isFollower ? 'follow_back' : 'none',
              isFollower,
            },
          }));
        }
        toast.success('Unfollowed');
        return { success: true };
      } catch (error) {
        __log.error('❌ Unfollow failed:', error);
        _inFlightFollowTargets.delete(pairKey);
        
        // Rollback
        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
          if (state.followStatusTargetId === followingId) {
            state.followStatus = previousFollowStatus;
          }
          if ((state.profile?.uid || state.profile?.id) === followingId) {
            state.profile.followerCount = previousFollowerCount;
            if (previousProfileFriendCount !== null) state.profile.friendCount = previousProfileFriendCount;
          }
          if (isCurrentProfileTarget && previousStoreFriendCount !== null) {
            state.friendCount = previousStoreFriendCount;
          }
        });
        
        toast.error('Failed to unfollow user');
        return { success: false, error };
      }
    },
    
    /**
     * Update follow status directly
     * @param {string} followerId - Follower user ID
     * @param {string} followingId - Following user ID
     * @param {boolean} isFollowing - Follow status
     */
    updateFollowStatus: (followerId, followingId, isFollowing) => {
      set((state) => {
        // Ignore a late edge event for a profile that is no longer active.
        if ((state.profile?.uid || state.profile?.id) !== followingId) return;
        const wasFollowing = state.followStatusTargetId === followingId && state.followStatus?.isFollowing === true;
        state.followStatusTargetId = followingId;
        state.followStatus = {
          ...state.followStatus,
          isFollowing,
          isMutualFriend: Boolean(isFollowing && state.followStatus?.isFollower),
        };
        if (
          wasFollowing !== Boolean(isFollowing) &&
          typeof state.profile.followerCount === 'number' &&
          Number.isFinite(state.profile.followerCount)
        ) {
          state.profile.followerCount = isFollowing
            ? state.profile.followerCount + 1
            : Math.max(0, state.profile.followerCount - 1);
        }
      });
    },
    
    /**
     * Withdraw a pending follow request to a private account. Without this the
     * requester's control stayed on "Requested" with no way back.
     */
    cancelFollowRequest: async (fromUserId, toUserId) => {
      if (!fromUserId || !toUserId) return { success: false };
      const pairKey = `${fromUserId}_${toUserId}`;
      if (_inFlightFollowTargets.has(pairKey)) return { success: false };
      const matchesStoreTarget = !get().followStatusTargetId || get().followStatusTargetId === toUserId;
      const previousFollowStatus = matchesStoreTarget ? get().followStatus : null;
      _inFlightFollowTargets.add(pairKey);
      set((state) => {
        state.followLoading = true;
        if (!state.followStatusTargetId || state.followStatusTargetId === toUserId) {
          state.followStatusTargetId = toUserId;
          state.followStatus = {
            ...state.followStatus,
            isFollowing: false,
            isMutualFriend: false,
            requestStatus: null,
          };
        }
      });
      try {
        const userService = (await import('../services/userService.js')).getUserService();
        await userService.cancelFollowRequest(fromUserId, toUserId);
        _inFlightFollowTargets.delete(pairKey);
        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
        });
        patchSwrAfterFollowMutation(fromUserId, toUserId, {
          isFollowing: false,
          requestStatus: null,
        });
        patchWarmConnectionsFollow(fromUserId, toUserId, {
          isFollowing: false,
          isMutualFriend: false,
          requestStatus: null,
        });
        if (typeof window !== 'undefined') {
          const isFollower = Boolean(get().followStatus?.isFollower);
          window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
            detail: {
              targetUserId: toUserId,
              followState: isFollower ? 'follow_back' : 'none',
              isFollower,
            },
          }));
        }
        toast.success('Follow request withdrawn');
        return { success: true };
      } catch (error) {
        _inFlightFollowTargets.delete(pairKey);
        set((state) => {
          state.followLoading = _inFlightFollowTargets.size > 0;
          if (!state.followStatusTargetId || state.followStatusTargetId === toUserId) {
            state.followStatus = previousFollowStatus;
          }
        });
        toast.error('Could not withdraw request');
        return { success: false, error };
      }
    },

    /**
     * Adjust optimistic like tally for a single post in the loaded profile grid
     * and roll the delta into `postsLikesCount` / `profile.likesReceived`.
     * @param {string} postId
     * @param {number} delta
     */
    adjustPostLikes: (postId, delta) => {
      if (!postId || !Number.isFinite(Number(delta))) return false;
      const numericDelta = Number(delta);
      let updatedInPosts = false;
      let targetOwnerUid = null;
      let nextLikesTotal = null;
      set((state) => {
        const post = state.posts.find((p) => p && p.id === postId);
        if (post) {
          const currentLikes = Number(post.stats?.likes ?? post.likes ?? post.likesCount ?? 0) || 0;
          const nextLikes = Math.max(0, currentLikes + numericDelta);
          post.likes = nextLikes;
          post.likesCount = nextLikes;
          post.stats = { ...(post.stats || {}), likes: nextLikes };
          updatedInPosts = true;
        }
        if (typeof state.postsLikesCount === 'number' && Number.isFinite(state.postsLikesCount)) {
          state.postsLikesCount = Math.max(0, state.postsLikesCount + numericDelta);
          nextLikesTotal = state.postsLikesCount;
        }
        if (state.profile && typeof state.profile.likesReceived === 'number' && Number.isFinite(state.profile.likesReceived)) {
          state.profile.likesReceived = Math.max(0, state.profile.likesReceived + numericDelta);
          nextLikesTotal = nextLikesTotal ?? state.profile.likesReceived;
          targetOwnerUid = state.profile.uid || state.profile.id || null;
        }
        // The profile screens resolve likes with `Math.max` across every
        // candidate. Leaving a stale `metrics.likesCount` behind re-inflated a
        // count that had just been decremented.
        if (state.profile?.metrics) {
          for (const key of ['likesCount', 'totalLikes']) {
            const value = Number(state.profile.metrics[key]);
            if (Number.isFinite(value)) {
              state.profile.metrics[key] = Math.max(0, value + numericDelta);
            }
          }
        }
      });
      const currentViewer = get().viewerUid || useAppStore.getState().currentUser?.uid || null;
      if (targetOwnerUid && typeof nextLikesTotal === 'number') {
        syncActiveSwrCache(targetOwnerUid, {
          posts: get().posts,
          postsLikesCount: nextLikesTotal,
        });
        if (currentViewer && targetOwnerUid === currentViewer && get().isOwner) {
          patchWarmProfile(currentViewer, {
            likesReceived: nextLikesTotal,
            postsLikesCount: nextLikesTotal,
          });
        }
      }
      return updatedInPosts;
    },

    /**
     * Set active tab
     * @param {string} tab - Tab name
     */
    setActiveTab: (tab) => {
      set((state) => {
        state.activeTab = tab;
      });
    },
    
    /**
     * Clear all profile state
     */
    clear: () => {
      _inFlightProfileKey = null;
      _inFlightProfilePromise = null;
      _lastCompletedProfileKey = null;
      _lastCompletedProfileAt = 0;
      _activeSwrKey = null;
      _activeSwrAliasKey = null;
      _swrProfileCache.clear();
      _trackedProfileViews.clear();
      _secondaryInflight.clear();
      set((state) => {
        const nextSeq = (state.requestSeq || 0) + 1;
        const nextLoads = {};
        for (const k of Object.keys(state.loadSeq || {})) nextLoads[k] = (state.loadSeq[k] || 0) + 1;
        Object.assign(state, initialState);
        // Keep the bumped tokens so any in-flight load for the previous account
        // is discarded when it resolves.
        state.requestSeq = nextSeq;
        state.loadSeq = nextLoads;
      });
    },
    
    /**
     * Reset store to initial state
     */
    reset: () => {
      _inFlightProfileKey = null;
      _inFlightProfilePromise = null;
      _lastCompletedProfileKey = null;
      _lastCompletedProfileAt = 0;
      _activeSwrKey = null;
      _activeSwrAliasKey = null;
      _swrProfileCache.clear();
      _trackedProfileViews.clear();
      _secondaryInflight.clear();
      _inFlightFollowTargets.clear();
      set(() => ({ ...initialState }));
    },
  }))
);

export const selectProfile = (state) => state.profile;
export const selectIsOwner = (state) => state.isOwner;
export const selectFollowStatus = (state) => state.followStatus;
export const selectPosts = (state) => state.posts;
export const selectHighlights = (state) => state.highlights;
export const selectActiveTab = (state) => state.activeTab;
export const selectLoading = (state) => state.loading;
export const selectError = (state) => state.error;

export default useProfileStore;
