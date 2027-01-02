import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
// src/services/userService.js

import { addCoins as monetizationAddCoins } from './monetizationService.js';
import { getStorageService } from './storageService.js';
import { countersManager } from '../utils/CountersManager.js';
import { cacheManager } from '../utils/CacheManager.js';
import { NEW_USER_DEFAULTS } from '../shared/levelConfig.cjs';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { errorHandler } from '../utils/ErrorHandler.js';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { PROFILE_CONSTRAINTS, validateProfileUpdate, PRIVATE_PROFILE_FIELDS, PRIVATE_PROFILE_COLLECTION, splitProfileFields } from "../config/profileContracts.js";
import { AVATAR_PALETTES } from '../utils/avatarUtils.js';
import { resolveCapabilities, canReadPresence } from './profileCapabilityEngine.js';
import { projectProfileForViewer, resolveActorName, isPlaceholderName, IDENTITY_INFO_FIELDS, CREATOR_INFO_FIELDS } from './profileReadModel.js';

// Descriptive identity that must not live on the signed-in-readable
// `users/{uid}` document. `profile_info/details` is gated by the
// `profile.privacy.profileInfo` scope in firestore.rules.
const PROFILE_IDENTITY_FIELDS = Object.freeze([...IDENTITY_INFO_FIELDS, 'links']);
// Creator-suite fields have their own `profile.privacy.creatorInfo` scope and
// therefore their own gated subdocument.
const PROFILE_CREATOR_FIELDS = Object.freeze([...CREATOR_INFO_FIELDS]);
import { socialGraphService } from './socialGraphService.js';
import {
  invalidateWarmConnections,
  invalidateWarmFeedsForAuthor,
  patchWarmConnectionsFollow,
  invalidateWarmPublicProfilesForTarget,
  removeWarmCommunities,
  removeWarmEvents,
  removeWarmSaved,
  removeWarmMarketplace,
  removeWarmSpaces,
} from '../utils/localContentCache.js';
import { buildUserSearchTokens } from '../utils/searchTokens.js';

const USER_CONFIG = {
  MAX_USERNAME_ATTEMPTS: 50,
  DEFAULT_USERNAME_LENGTH: PROFILE_CONSTRAINTS.USERNAME.MAX_LENGTH,
  CACHE_EXPIRY: 5 * 60 * 1000,           // 5 min general profile cache
  RECOMMENDATION_CACHE_MS: 60 * 1000,    // 60 sec throttle for friend recommendations
  CREATOR_THRESHOLD: 5,
  MUTUAL_FRIENDS_MAX_FOLLOWS: 1000,
  FRIENDS_OF_FRIENDS_MAX_FRIENDS: 200,
  FRIENDS_OF_FRIENDS_MAX_CANDIDATES: 100,
  AVATAR_PALETTES,
  FRIENDS_PAGE_SIZE: 50,
  DEFAULT_RECOMMENDATIONS_LIMIT: 20,
  CACHE_MAX_ENTRIES: 500,
};

class ProfessionalUserService {
  constructor() {
    this.firestore = null;
    this.auth = null;
    this.initialized = false;
    this.cache = new Map();               // { key: { data, timestamp } }
    this.usernameCache = new Map();       // { username: { available, timestamp } }
    this.usernameAttempts = new Map();
    this.avatarCache = new Map();
    this.recommendationCache = new Map();
    this.inFlightRequests = new Map();
    this._dailyFollowerSnapshotDone = new Set();
    this._recordedActiveDays = new Set();
    this._activeDayInflight = new Map();
    this._cacheCleanupInterval = null;

    // User service ready

    if (typeof window !== 'undefined') {
      this._cacheCleanupInterval = unrefTimer(setInterval(() => this._cleanupExpiredCache(), 10 * 60 * 1000));
    }
  }

  /**
   * Resolve only the Firestore handle. The initial profile snapshot needs
   * Firestore, not Auth persistence; `getAuthInstance()` can spend up to 1.5 s
   * waiting for IndexedDB before it resolves. Keeping that wait out of the
   * profile-attach path lets the listener start as soon as Auth has a user.
   * Service methods still call `initialize()`, which waits for Auth.
   */
  async ensureFirestoreReady() {
    if (this.firestore) return this.firestore;
    if (this._firestoreInitPromise) return this._firestoreInitPromise;
    this._firestoreInitPromise = (async () => {
      const firebase = await import('../firebase/firebase.js');
      this._firebaseModule = firebase;
      this.firestore = await firebase.getFirestoreInstance();
      return this.firestore;
    })().finally(() => {
      this._firestoreInitPromise = null;
    });
    return this._firestoreInitPromise;
  }

  async initialize() {
    if (this.initialized) return this.firestore;
    try {
      const firestore = await this.ensureFirestoreReady();
      const firebase = this._firebaseModule || await import('../firebase/firebase.js');
      // `getAuthInstance()` waits for auth persistence (IndexedDB) to settle.
      // Service methods need the auth handle; the initial profile listener
      // deliberately uses `ensureFirestoreReady()` instead.
      if (!this.auth && typeof firebase.getAuthInstance === 'function') {
        this.auth = await raceWithTimeout(
          firebase.getAuthInstance().catch(() => null),
          1500,
          { fallback: null, adaptive: false },
        );
      }

      this.initialized = true;
      return firestore;
    } catch (error) {
      logger.error('❌ Init failed:', error);
      throw error;
    }
  }

  primeProfileCache(userId, requesterId, profile) {
    if (!userId || !profile) return;
    const key = requesterId ? `profile_${userId}_${requesterId}_normal` : `profile_${userId}`;
    this.cache.set(key, { data: profile, timestamp: Date.now() });
  }

  async _ensureInitialized() {
    if (!this.initialized || !this.firestore) await this.initialize();
    await countersManager._ensure().catch(() => null);
    return this.firestore;
  }

  async ensureInitialized() {
    return this._ensureInitialized();
  }

  async _getNotificationsService() {
    const mod = await import('./notificationsService.js');
    return mod.getNotificationsService();
  }

  _invalidateUserCache(userId) {
    if (!userId) return;
    const options = arguments.length > 1 && arguments[1] && typeof arguments[1] === 'object' ? arguments[1] : {};
    const preserveSafety = options?.preserveSafety === true;
    const skipFeedInvalidation = options?.skipFeedInvalidation === true;
    const emitConnectionsMutated = options?.emitConnectionsMutated !== false;
    // Delete all cache keys that start with profile_${userId} or direct userId key
    const keysToDelete = [];
    for (const key of this.cache.keys()) {
      if (key === userId || key.startsWith(`profile_${userId}`) || key.startsWith(`profile_${userId}_`) || key.startsWith(`private_${userId}`) || key.startsWith(`identity_${userId}`)) {
        keysToDelete.push(key);
        continue;
      }
      // `follow_{follower}_{following}` answers a relationship question, so it
      // is stale the moment EITHER endpoint's graph changes. It was never
      // invalidated: the Follow button reverted to "Follow" within the 60s TTL
      // and a stale tap then drifted the displayed follower count by one.
      if (key.startsWith('follow_')) {
        const rest = key.slice('follow_'.length);
        if (rest.startsWith(`${userId}_`) || rest.endsWith(`_${userId}`)) keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(k => this.cache.delete(k));
    this.avatarCache.delete(`avatar_${userId}`);
    // Recommendation entries are keyed `${uid}_${limit}` now; deleting the bare
    // uid left every limit-scoped page stale after a follow/block/mute.
    for (const key of [...this.recommendationCache.keys()]) {
      if (key === userId || key.startsWith(`${userId}_`)) this.recommendationCache.delete(key);
    }
    // Every graph mutation (follow/unfollow/block/mute/restrict/accept-request)
    // funnels through here, so this is the single point that keeps the spine's
    // edge + list caches from going stale. Preserve safety caches on follow/profile writes.
    socialGraphService.invalidate(userId, {
      preserveSafety,
      preserveRelationshipPair: options?.preserveRelationshipPair,
    });
    // Centralized cross-service invalidation (CacheManager + local warm stores).
    cacheManager.invalidateUser(userId);
    // The profile store keeps a 60 s SWR projection per target/viewer. A block,
    // mute or follow changes the capability decision, so a pre-mutation
    // projection must not stay "fresh" on the next visit.
    import('../store/profileStore.js')
      .then(({ invalidateProfileCache }) => invalidateProfileCache?.(userId))
      .catch(logIgnored('src/services/userService.js:invalidate-profile-swr'));
    removeWarmSaved(userId);
    removeWarmMarketplace(userId);
    removeWarmSpaces(userId);
    // `feedService` caches the viewer's hidden-author set (blocked + blocked_by +
    // muted) under `hidden_${uid}`; drop it explicitly so a mute/block hides the
    // author's posts on the next feed read instead of waiting out the TTL.
    if (!skipFeedInvalidation) {
      import('./feedService.js')
        .then(({ getFeedService }) => getFeedService?.().invalidateViewerFeed?.(userId))
        .catch(logIgnored('src/services/userService.js:117'));
      // A direct Spark read caches the viewer's access decision; a block/mute
      // must drop it or the cached player bypasses the graph for the TTL.
      import('./videoService.js')
        .then(({ getVideoService }) => getVideoService?.().cache?.invalidateViewerCache?.(userId))
        .catch(logIgnored('src/services/userService.js:videoViewerCache'));
      // Story/Vibe feeds cache the hidden-author-filtered group list under a
      // viewer-scoped key. A block/mute must drop it in the same turn, or the
      // muted author's Vibes stay on screen for the cache TTL.
      import('./storyService.js')
        .then(({ getStoryService }) => getStoryService?.()._invalidateFeedCache?.(userId))
        .catch(logIgnored('src/services/userService.js:121'));
      // Directory/event warm pages are viewer-filtered (blocked/muted authors),
      // so a graph mutation must drop them in the same turn.
      removeWarmCommunities(userId);
      removeWarmEvents(userId);
      // Comment threads and single-comment reads cache the hidden-author
      // decision under a viewer key; a block/mute must drop them too.
      import('./commentService.js')
        .then(({ getCommentService }) => getCommentService?.().invalidateViewerCache?.(userId))
        .catch(logIgnored('src/services/userService.js:commentViewerCache'));
      // The ad feed is viewer-scoped and block-filtered server-side, but the
      // client caches the response for 60s. Drop it so a new block cannot keep
      // serving that advertiser's creative from cache.
      import('./advertisingService.js')
        .then(({ advertisingService }) => advertisingService?.clearFeedAdsCache?.())
        .catch(logIgnored('src/services/userService.js:adFeedCache'));
      // The inbox caches its hidden-sender set for 60s; a new block/mute must
      // hide already-delivered rows immediately, not after the TTL.
      import('./notificationsService.js')
        .then(({ getNotificationsService }) => getNotificationsService?.()._invalidateUserCache?.(userId))
        .catch(logIgnored('src/services/userService.js:notificationsHiddenSenders'));
      // The messaging inbox caches its conversation list separately; a block
      // must drop it in the same turn or the direct thread stays visible until
      // its TTL expires.
      import('./messagesService.js')
        .then(({ getMessagingService }) => getMessagingService?.()._invalidateUserConversationsCache?.(userId))
        .catch(logIgnored('src/services/userService.js:messagingConversationCache'));
    }
    if (!skipFeedInvalidation || options?.invalidateSearch) {
      // Search caches fused result pages, profile_info details, and warm results.
      // Drop them on safety mutations as well as profile create/update.
      import('./searchService.js')
        .then(({ getSearchService }) => getSearchService?.().invalidateSearchCache?.(userId))
        .catch(logIgnored('src/services/userService.js:126'));
    }
    if (emitConnectionsMutated) {
      if (!options?.preserveWarmConnections) {
        invalidateWarmConnections(userId, { preserveSafety });
      }
      invalidateWarmPublicProfilesForTarget(userId);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('arvdoul:connections_mutated', {
          detail: { userId, ...(options?.detail || {}) },
        }));
      }
    } else {
      invalidateWarmPublicProfilesForTarget(userId);
    }
  }

  // Broadcast that the pending friend-request set changed so nav badges refresh
  // without waiting for the next window focus.
  _notifyFriendRequestsChanged() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:friend-request-changed'));
    }
  }

  _notifyFollowRequestsChanged() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:follow-request-changed'));
    }
  }

  _getCachedIsFollower(actorUserId, targetUserId) {
    if (!actorUserId || !targetUserId) return undefined;
    const edge = socialGraphService?.edgeCache?.get?.(`edge_${actorUserId}_${targetUserId}`)?.data;
    if (edge && typeof edge.isFollower === 'boolean') return edge.isFollower;
    const followEdge =
      socialGraphService?.followEdgeCache?.get?.(`follow_${actorUserId}_${targetUserId}_req`)?.data ||
      socialGraphService?.followEdgeCache?.get?.(`follow_${actorUserId}_${targetUserId}_noreq`)?.data;
    if (followEdge && typeof followEdge.isFollower === 'boolean') return followEdge.isFollower;
    const revCache = this.cache?.get?.(`follow_${actorUserId}_${targetUserId}_rev`)?.data;
    if (revCache && typeof revCache.isFollower === 'boolean') return revCache.isFollower;
    return undefined;
  }

  _emitFollowChanged(actorUserId, targetUserId, followState, extra = {}) {
    if (!targetUserId || !followState) return;
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const resolvedIsFollower = typeof extra.isFollower === 'boolean'
        ? extra.isFollower
        : this._getCachedIsFollower(actorUserId, targetUserId);
      const effectiveState =
        followState === 'none' && resolvedIsFollower === true
          ? 'follow_back'
          : followState;
      window.dispatchEvent(new CustomEvent('arvdoul:follow-changed', {
        detail: {
          actorUserId: actorUserId || null,
          targetUserId,
          followState: effectiveState,
          ...extra,
          ...(typeof resolvedIsFollower === 'boolean' ? { isFollower: resolvedIsFollower } : {}),
        },
      }));
    }
  }

  _hasRecordedActiveDay(userId, todayStr) {
    if (!userId || !todayStr) return false;
    const key = `${userId}_${todayStr}`;
    if (this._recordedActiveDays.has(key)) return true;
    try {
      if (
        typeof localStorage !== 'undefined' &&
        (localStorage.getItem(`arvdoul_active_day_${userId}`) === todayStr ||
          localStorage.getItem(`arvdoul_daily_login_${userId}`) === todayStr)
      ) {
        this._recordedActiveDays.add(key);
        return true;
      }
    } catch (error) { logIgnored('src/services/userService.js:250')(error); /* storage restricted */ }
    return false;
  }

  _markRecordedActiveDay(userId, todayStr) {
    if (!userId || !todayStr) return;
    this._recordedActiveDays.add(`${userId}_${todayStr}`);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`arvdoul_active_day_${userId}`, todayStr);
        localStorage.setItem(`arvdoul_daily_login_${userId}`, todayStr);
        localStorage.setItem(`arvdoul_daily_login_verified_${userId}`, todayStr);
      }
    } catch (error) { logIgnored('src/services/userService.js:263')(error); /* storage restricted */ }
  }

  _clearRecordedActiveDay(userId, todayStr) {
    if (!userId || !todayStr) return;
    this._recordedActiveDays.delete(`${userId}_${todayStr}`);
    try {
      if (typeof localStorage !== 'undefined') {
        if (localStorage.getItem(`arvdoul_active_day_${userId}`) === todayStr) {
          localStorage.removeItem(`arvdoul_active_day_${userId}`);
        }
        if (localStorage.getItem(`arvdoul_daily_login_${userId}`) === todayStr) {
          localStorage.removeItem(`arvdoul_daily_login_${userId}`);
        }
        if (localStorage.getItem(`arvdoul_daily_login_verified_${userId}`) === todayStr) {
          localStorage.removeItem(`arvdoul_daily_login_verified_${userId}`);
        }
      }
    } catch (error) { logIgnored('src/services/userService.js:281')(error); /* storage restricted */ }
  }

  _recordActiveDayOnce(userId, todayStr) {
    if (!userId || !todayStr || this._hasRecordedActiveDay(userId, todayStr)) {
      return Promise.resolve(null);
    }
    const key = `${userId}_${todayStr}`;
    const existing = this._activeDayInflight.get(key);
    if (existing) return existing;

    const req = import('./levelSystemService.js')
      .then(({ levelSystemService }) => levelSystemService.recordActiveDay({ userId }))
      .then((res) => {
        if (res?.success) {
          this._markRecordedActiveDay(userId, todayStr);
        }
        return res;
      })
      .catch((err) => {
        this._clearRecordedActiveDay(userId, todayStr);
        logger.debug('recordActiveDay failed', { userId, error: err?.message });
        return null;
      })
      .finally(() => {
        if (this._activeDayInflight.get(key) === req) {
          this._activeDayInflight.delete(key);
        }
      });

    this._activeDayInflight.set(key, req);
    return req;
  }

  /**
   * Record today's follower-count snapshot (feeds real growth analytics).
   * One write per user per day - cheap and bounded.
   */
  async _recordFollowerSnapshotIfDue(userId) {
    try {
      const firebaseMod = await import('../firebase/firebase.js');
      const auth = await firebaseMod.getAuthInstance().catch(() => null);
      if (!auth?.currentUser?.uid || auth.currentUser.uid !== userId) {
        // user_daily_stats is strictly owner-written under Firestore rules.
        return;
      }

      const today = new Date().toISOString().split('T')[0];
      const memKey = `${userId}_${today}`;
      if (this._dailyFollowerSnapshotDone.has(memKey)) return;
      try {
        if (typeof localStorage !== 'undefined' && localStorage.getItem(`arvdoul_follower_snap_${userId}`) === today) {
          this._dailyFollowerSnapshotDone.add(memKey);
          return;
        }
      } catch (error) { logIgnored('src/services/userService.js:336')(error); /* storage restricted */ }

      const { doc, getDoc, setDoc, serverTimestamp } = await import('firebase/firestore');
      const snapRef = doc(this.firestore, 'user_daily_stats', memKey);
      const existing = await getDoc(snapRef);
      if (existing.exists()) {
        this._dailyFollowerSnapshotDone.add(memKey);
        try {
          if (typeof localStorage !== 'undefined') localStorage.setItem(`arvdoul_follower_snap_${userId}`, today);
        } catch (error) { logIgnored('src/services/userService.js:345')(error); /* storage restricted */ }
        return; // already recorded today
      }
      const followerCount = await countersManager.get({ docPath: `users/${userId}`, field: 'followerCount', fallback: 0 });
      await setDoc(snapRef, {
        userId,
        type: 'follower_count',
        date: today,
        value: followerCount,
        recordedAt: serverTimestamp(),
      }, { merge: true });
      this._dailyFollowerSnapshotDone.add(memKey);
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(`arvdoul_follower_snap_${userId}`, today);
      } catch (error) { logIgnored('src/services/userService.js:359')(error); /* storage restricted */ }
    } catch (e) {
      logger.debug('Follower snapshot skipped', { error: e.message, userId });
    }
  }

  generateDefaultAvatar(userId, displayName = '') {
    try {
      let hash = 0;
      for (let i = 0; i < userId.length; i++) {
        hash = ((hash << 5) - hash) + userId.charCodeAt(i);
        hash = hash & hash;
      }
      hash = Math.abs(hash);

      let initials = '';
      if (displayName && displayName.trim()) {
        const parts = displayName.trim().split(/\s+/);
        initials = parts.length >= 2
          ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
          : displayName.substring(0, 2).toUpperCase();
      } else {
        initials = String(userId || '').replace(/[^\w]/g, '').substring(0, 2).toUpperCase();
      }
      initials = initials.replace(/[^\w\u0400-\u04FF]/g, '').substring(0, 2) || 'U';
      if (initials.length === 1) initials += initials;

      const palette = USER_CONFIG.AVATAR_PALETTES[hash % USER_CONFIG.AVATAR_PALETTES.length];
      const patternId = `pattern_${hash.toString(16)}`;
      const size = 200;
      const fontSize = initials.length === 2 ? 70 : 80;
      const textX = size / 2;
      const textY = size / 2 + fontSize / 3;

      const svg = `
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="gradient${hash}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.primary}" />
      <stop offset="100%" stop-color="${palette.secondary}" />
    </linearGradient>
    <pattern id="${patternId}" x="0" y="0" width="40" height="40" patternUnits="userSpaceOnUse">
      <circle cx="20" cy="20" r="8" fill="${palette.primary}" opacity="0.15"/>
      <circle cx="20" cy="20" r="4" fill="${palette.secondary}" opacity="0.3"/>
    </pattern>
    <filter id="shadow${hash}">
      <feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="rgba(0,0,0,0.2)" />
    </filter>
  </defs>
  <rect x="0" y="0" width="${size}" height="${size}" fill="url(#gradient${hash})" filter="url(#shadow${hash})" rx="${size/10}" />
  <rect x="0" y="0" width="${size}" height="${size}" fill="url(#${patternId})" rx="${size/10}" opacity="0.3" />
  <text x="${textX}" y="${textY}" text-anchor="middle" dominant-baseline="middle"
        font-family="'Segoe UI', 'Roboto', sans-serif" font-size="${fontSize}" font-weight="600"
        fill="${palette.text}" letter-spacing="1" style="user-select: none; pointer-events: none;">
    ${initials}
  </text>
</svg>`.trim();
      const base64 = btoa(unescape(encodeURIComponent(svg)));
      return `data:image/svg+xml;base64,${base64}`;
    } catch (error) {
      return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(
        '<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg"><rect width="200" height="200" fill="#3B82F6" rx="20"/><text x="100" y="110" text-anchor="middle" font-family="Arial" font-size="80" font-weight="bold" fill="white">U</text></svg>'
      )))}`;
    }
  }

  getAvatarUrl(userId, displayName, existingPhotoURL = null) {
    if (existingPhotoURL && !existingPhotoURL.includes('default-profile') && !existingPhotoURL.includes('data:image/svg+xml')) {
      return existingPhotoURL;
    }
    const cacheKey = `avatar_${userId}`;
    if (this.avatarCache.has(cacheKey)) return this.avatarCache.get(cacheKey);
    const url = this.generateDefaultAvatar(userId, displayName);
    this.avatarCache.set(cacheKey, url);
    return url;
  }

  async uploadAvatar(userId, file) {
    if (!userId || !file) {
      throw new Error('User ID and avatar image are required.');
    }
    const storageService = getStorageService();
    const result = await storageService.uploadFileWithProgress(file, `avatars/${userId}/avatar_${Date.now()}`, {
      compressImages: true,
      maxSize: 2 * 1024 * 1024,
      userId,
    });
    const downloadURL = typeof result?.downloadURL === 'string' && result.downloadURL.trim()
      ? result.downloadURL.trim()
      : null;
    if (!downloadURL) {
      throw new Error('Avatar upload succeeded without a download URL. Please try again.');
    }
    await this._ensureInitialized();
    const { doc, getDoc } = await import('firebase/firestore');
    // A failed existence read must not be mistaken for "no profile": that path
    // returned a successful upload while silently leaving the old avatar URL in
    // place. Only a confirmed missing document may skip the write.
    const userSnap = await getDoc(doc(this.firestore, 'users', userId));
    if (!userSnap.exists()) {
      throw new Error('Profile not found — the new avatar could not be saved.');
    }
    await this.updateUserProfile(userId, { photoURL: downloadURL });
    this.avatarCache.set(`avatar_${userId}`, downloadURL);
    return {
      ...result,
      downloadURL,
      photoURL: downloadURL,
      url: downloadURL,
    };
  }

  async checkUsernameAvailability(username, excludeUserId = null) {
    try {
      if (!username || typeof username !== 'string') return { available: false, error: 'Username required' };
      const normalized = username.toLowerCase().trim();
      const minLen = PROFILE_CONSTRAINTS.USERNAME.MIN_LENGTH;
      if (normalized.length < minLen) return { available: false, error: `Too short (minimum ${minLen} characters)` };
      if (normalized.length > USER_CONFIG.DEFAULT_USERNAME_LENGTH) return { available: false, error: `Too long (max ${USER_CONFIG.DEFAULT_USERNAME_LENGTH})` };
      if (!/^[a-z0-9._]+$/.test(normalized)) return { available: false, error: 'Only letters, numbers, dots, underscores allowed' };

      // Instant cache check (60-second TTL)
      const cached = this.usernameCache.get(normalized);
      if (cached && (Date.now() - cached.timestamp < 60000)) {
        if (cached.available || (excludeUserId && cached.userId === excludeUserId)) {
          return { available: true, username: normalized };
        }
        if (!cached.available && cached.userId !== excludeUserId) {
          return { available: false, exists: true, username: normalized };
        }
      }

      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      const ref = doc(this.firestore, 'usernames', normalized);
      const snap = await getDoc(ref);

      if (!snap.exists()) {
        this.usernameCache.set(normalized, { available: true, timestamp: Date.now() });
        return { available: true, username: normalized };
      }

      const existingUserId = snap.data().userId;
      this.usernameCache.set(normalized, { available: false, userId: existingUserId, timestamp: Date.now() });

      if (excludeUserId && existingUserId === excludeUserId) {
        return { available: true, username: normalized, exists: true, existingUserId };
      }

      return { available: false, exists: true, username: normalized, existingUserId, checkedAt: Date.now() };
    } catch (error) {
      const normalized = username?.toLowerCase().trim() || '';
      if (normalized.length < PROFILE_CONSTRAINTS.USERNAME.MIN_LENGTH) return { available: false, error: 'Too short' };
      if (normalized.length > USER_CONFIG.DEFAULT_USERNAME_LENGTH) return { available: false, error: 'Too long' };
      if (!/^[a-z0-9._]+$/.test(normalized)) return { available: false, error: 'Invalid characters' };
      // The lookup itself failed (offline / rules / SDK error). Reporting
      // `available: true` here let a taken username sail through the UI as
      // free; the honest answer is "cannot confirm", which fails closed and
      // leaves uniqueness to the server-side write.
      return { available: false, username: normalized, uncertain: true, error: error.message };
    }
  }

  async generateUniqueUsername(baseName, excludeUserId = null) {
    try {
      const raw = String(baseName || '').trim().toLowerCase();
      const isDigitsOnly = /^\+?\d+$/.test(raw) || /^user\s*\d*$/i.test(raw);
      
      let candidatePool = [];

      if (isDigitsOnly || raw.length === 0) {
        // High quality, brand-aligned creative roots instead of raw phone digits or ugly 'user_1234'
        const CREATIVE_ROOTS = ['arv', 'vibe', 'nova', 'echo', 'pulse', 'spark', 'flux', 'zenith', 'atlas', 'lunar'];
        const root = CREATIVE_ROOTS[Math.floor(Math.random() * CREATIVE_ROOTS.length)];
        const rand2 = Math.floor(10 + Math.random() * 89);
        const rand3 = Math.floor(100 + Math.random() * 899);
        const randHex = Math.random().toString(36).substring(2, 5);
        candidatePool = [
          `${root}_${rand3}`,
          `${root}${rand3}`,
          `${root}_${randHex}`,
          `the_${root}_${rand2}`,
          `${root}_official_${rand2}`,
          `${root}.${rand3}`
        ];
      } else {
        // Split names (e.g. "Jane Doe" or "jane.doe" or "jane_doe")
        const words = raw.split(/[\s._-]+/).filter(w => w.length > 0 && !/^\d+$/.test(w));
        const rand2 = Math.floor(10 + Math.random() * 89);
        const rand3 = Math.floor(100 + Math.random() * 899);
        const randHex = Math.random().toString(36).substring(2, 5);

        if (words.length >= 2) {
          const first = words[0].replace(/[^a-z0-9]/g, '').slice(0, 10);
          const last = words[1].replace(/[^a-z0-9]/g, '').slice(0, 10);
          if (first && last) {
            candidatePool = [
              `${first}_${last}`,
              `${first}${last}`,
              `${first}.${last}`,
              `the_${first}${last}`,
              `${first}_${last.charAt(0)}`,
              `${first.charAt(0)}_${last}`,
              `${first}_${last}_${rand2}`,
              `${first}${last}${rand2}`,
              `${first}_${last}_official`,
              `real_${first}_${last}`,
              `${first}_${last}_${randHex}`
            ];
          }
        }
        
        if (candidatePool.length === 0) {
          let clean = raw.replace(/[^a-z0-9_.]/g, '').replace(/^[._]+|[._]+$/g, '').slice(0, 14);
          if (clean.length < 3) clean = 'member';
          candidatePool = [
            clean,
            `${clean}_${rand2}`,
            `${clean}${rand2}`,
            `${clean}_${rand3}`,
            `${clean}${rand3}`,
            `the_${clean}`,
            `${clean}_official`,
            `${clean}_pro`,
            `${clean}_vibe`,
            `${clean}.${rand2}`,
            `${clean}_${randHex}`
          ];
        }
      }

      // Filter and sanitize every candidate
      const validCandidates = Array.from(new Set(candidatePool))
        .map(c => c.toLowerCase().replace(/[^a-z0-9._]/g, '').replace(/^[._]+|[._]+$/g, ''))
        .filter(c => c.length >= PROFILE_CONSTRAINTS.USERNAME.MIN_LENGTH && c.length <= USER_CONFIG.DEFAULT_USERNAME_LENGTH && /^[a-z0-9][a-z0-9._]*[a-z0-9]$/.test(c) && !c.includes('..') && !c.includes('__'));

      // Check in parallel
      const results = await Promise.all(
        validCandidates.map(async (candidate) => {
          const res = await this.checkUsernameAvailability(candidate, excludeUserId);
          return { candidate, available: res.available };
        })
      );

      const found = results.find(r => r.available);
      if (found) return found.candidate;

      // Last-resort fallback (the candidate list was exhausted)
      const basePrefix = validCandidates[0] ? validCandidates[0].slice(0, 10) : 'arv_user';
      return `${basePrefix}_${Date.now().toString(36).slice(-4)}${Math.random().toString(36).substring(2, 4)}`.slice(0, USER_CONFIG.DEFAULT_USERNAME_LENGTH);
    } catch (error) {
      logger.error('Username generation failed, using instant fallback:', error);
      const emergency = `arv_${Date.now().toString(36).slice(-4)}_${Math.random().toString(36).substring(2, 5)}`;
      return emergency.slice(0, USER_CONFIG.DEFAULT_USERNAME_LENGTH);
    }
  }

  /**
   * Resolves a profile by username, falling back to the immutable
   * previous_usernames index so shared/QR links keep working after a rename.
   * @param {string} username - Username, optionally prefixed with '@'
   * @returns {Promise<Object|null>} Profile, or null when not found
   */
  async getUserByUsername(username, requesterId = null) {
    if (!username || typeof username !== 'string') return null;
    const clean = username.replace(/^@/, '').toLowerCase().trim();
    if (!clean) return null;

    await this._ensureInitialized();
    const { doc, getDoc } = await import('firebase/firestore');

    for (const collection of ['usernames', 'previous_usernames']) {
      try {
        const snap = await getDoc(doc(this.firestore, collection, clean));
        const userId = snap.exists() ? snap.data()?.userId : null;
        if (userId) {
          const profile = await this.getUserProfile(userId, requesterId);
          if (profile) return profile;
        }
      } catch (error) {
        logger.warn(`Username lookup failed in ${collection}:`, error);
      }
    }
    return null;
  }

  /**
   * Resolve a QR/deep-link target through the server before navigating. A QR
   * code is an address, not a credential: the social-gateway resolves the
   * uid/handle with Admin credentials and re-checks both block directions and
   * the target's privacy state. The client never treats a parsed QR string as
   * proof that a profile is visible.
   */
  async resolveQrIdentity(target) {
    const cleaned = String(target || '').trim().replace(/^@+/, '').slice(0, 128);
    if (!cleaned) return { success: false, available: false, reason: 'invalid' };
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    return callFunction(FUNCTIONS.RESOLVE_PROFILE_IDENTITY, { target: cleaned });
  }

  async _raceTimeout(promise, ms, fallback = null) {
    let timerId;
    try {
      return await Promise.race([
        promise,
        new Promise((resolve) => {
          timerId = setTimeout(() => resolve(fallback), adaptiveTimeoutMs(ms, { minMs: 1 }));
        }),
      ]);
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  async getUserProfile(userId, requesterId = null, options = {}) {
    if (!userId) return null;
    await this._ensureInitialized();
    const viewAs = options.viewAs || null; // e.g. 'public', 'follower', 'connection'
    const cacheKey = requesterId ? `profile_${userId}_${requesterId}_${viewAs || 'normal'}` : `profile_${userId}`;

    // L1 Memory cache
    if (!options.force && !options.forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < USER_CONFIG.CACHE_EXPIRY) {
        return cached.data;
      }
      const inflight = this.inFlightRequests.get(cacheKey);
      if (inflight) return inflight;
    }

    const requestPromise = this._loadUserProfileInternal(userId, requesterId, options, cacheKey);
    this.inFlightRequests.set(cacheKey, requestPromise);
    try {
      return await requestPromise;
    } finally {
      if (this.inFlightRequests.get(cacheKey) === requestPromise) {
        this.inFlightRequests.delete(cacheKey);
      }
    }
  }

  async _loadUserProfileInternal(userId, requesterId, options, _cacheKey) {
    return trackLoadSpan(
      { category: 'profile', label: 'Load profile', detail: String(userId || '').slice(0, 14) },
      async () => {
        const viewAs = options.viewAs || null;

        // L2 LocalStorage cache intentionally removed. It was keyed by target only
        // (`arvdoul_prof_${userId}`) and ignored the requester, so an owner's own
        // unmasked projection (coins, links, presence) could be served to a
        // different viewer on the same browser. Viewer-scoped projections must not
        // be persisted to a shared store.

        const [{ doc, getDoc }, firebaseMod] = await Promise.all([
          import('firebase/firestore'),
          import('../firebase/firebase.js'),
        ]);
    let snap = null;
    let readFailed = null;
    let resolvedUserId = userId;

    // Handle @username or username passed instead of uid
    const cleanId = String(userId || '').replace(/^@/, '').toLowerCase().trim();
    const looksLikeUid = Boolean(
      userId &&
      !String(userId).startsWith('@') &&
      String(userId).length >= 15 &&
      /^[A-Za-z0-9_-]+$/.test(String(userId))
    );
    const speculativeIsSelf = Boolean((requesterId && requesterId === userId) || options.forSelf === true);
    const speculativeIsOwner = Boolean(requesterId && requesterId === userId);

    const buildParallelReads = (uidForReads, isSelfForReads, isOwnerForReads) => ({
      privatePromise: isSelfForReads
        ? this._raceTimeout(
            getDoc(doc(this.firestore, PRIVATE_PROFILE_COLLECTION, uidForReads)).catch((e) => {
              logger.warn('Private profile merge skipped', { userId: uidForReads, error: e?.message });
              return null;
            }),
            3500,
            null
          )
        : Promise.resolve(null),
      relationPromise: (requesterId && !isOwnerForReads)
        ? this._raceTimeout(
            socialGraphService.getRelationship(requesterId, uidForReads).catch(() => null),
            6000,
            null
          )
        : Promise.resolve(null),
      profileInfoPromise: this._raceTimeout(
        getDoc(doc(this.firestore, 'users', uidForReads, 'profile_info', 'details')).catch((e) => {
          logger.debug('profile_info read skipped (scope denied)', { userId: uidForReads, error: e?.message });
          return null;
        }),
        3000,
        null
      ),
      creatorInfoPromise: this._raceTimeout(
        getDoc(doc(this.firestore, 'users', uidForReads, 'profile_info', 'creator')).catch((e) => {
          logger.debug('creator_info read skipped (scope denied)', { userId: uidForReads, error: e?.message });
          return null;
        }),
        3000,
        null
      ),
      ownerPresencePromise: (requesterId && isOwnerForReads)
        ? this._raceTimeout(
            getDoc(doc(this.firestore, 'user_presence', uidForReads)).catch((e) => {
              logger.debug('presence read skipped (scope denied or offline)', { userId: uidForReads, error: e?.message });
              return null;
            }),
            2500,
            null
          )
        : Promise.resolve(null),
    });

    const parallelAuthPromise = firebaseMod.auth
      ? Promise.resolve(firebaseMod.auth)
      : this._raceTimeout(
          firebaseMod.getAuthInstance().catch(() => null),
          2000,
          null
        );

    const speculativeReads = looksLikeUid
      ? buildParallelReads(userId, speculativeIsSelf, speculativeIsOwner)
      : null;

    try {
      // This is the one mandatory read behind every profile surface. A 3.5 s
      // cutoff turned an ordinary high-latency (cross-region / mobile) read
      // into a hard "profile not found"; keep a bound, but one that reflects a
      // real network round trip rather than a local cache hit.
      snap = await raceWithTimeout(
        getDoc(doc(this.firestore, 'users', resolvedUserId)),
        12000,
        { timeoutError: 'User fetch timeout', adaptive: false },
      );

      if ((!snap || !snap.exists()) && !looksLikeUid) {
        // A username lookup must be bounded like the mandatory user read. An
        // unbounded fallback here could leave the profile screen loading
        // forever after a missing/cached user document.
        const lookupTimeoutMs = adaptiveTimeoutMs(4000);
        const readUserByResolvedId = async (resolvedId) => {
          try {
            return await raceWithTimeout(
              getDoc(doc(this.firestore, 'users', resolvedId)),
              lookupTimeoutMs,
              { timeoutError: 'Resolved profile fetch timeout', adaptive: false },
            );
          } catch (err) {
            readFailed = err;
            logger.warn('Resolved profile lookup failed', { userId: resolvedId, error: err?.message });
            return null;
          }
        };
        // Attempt username lookup
        const unameSnap = await this._raceTimeout(
          getDoc(doc(this.firestore, 'usernames', cleanId)).catch(() => null),
          lookupTimeoutMs,
          null
        );
        if (unameSnap && unameSnap.exists() && unameSnap.data()?.userId) {
          resolvedUserId = unameSnap.data().userId;
          snap = await readUserByResolvedId(resolvedUserId);
        } else {
          // Attempt previous username lookup for immutable redirect
          const prevSnap = await this._raceTimeout(
            getDoc(doc(this.firestore, 'previous_usernames', cleanId)).catch(() => null),
            lookupTimeoutMs,
            null
          );
          if (prevSnap && prevSnap.exists() && prevSnap.data()?.userId) {
            resolvedUserId = prevSnap.data().userId;
            snap = await readUserByResolvedId(resolvedUserId);
          }
        }
      }
    } catch (fetchErr) {
      readFailed = fetchErr;
      logger.warn('getDoc for user profile timed out or failed', { userId, error: fetchErr?.message });
    }

    // A failed read is not an absent profile. Callers that create a profile on
    // a null result (sign-in recovery) must opt into the strict mode so a
    // transient network failure cannot be mistaken for "new user".
    if (!snap && readFailed && options.throwOnReadError) {
      const causeCode = String(readFailed?.code || '').toLowerCase();
      const causeMessage = String(readFailed?.message || '').toLowerCase();
      const timedOut = causeMessage.includes('timeout') || causeCode.includes('deadline') || causeCode.includes('timeout');
      const denied = causeCode.includes('permission-denied') || causeCode.includes('unauthenticated');
      const offline = causeCode.includes('unavailable') || causeCode.includes('network') || causeMessage.includes('offline') || causeMessage.includes('failed to fetch');
      const reason = timedOut ? 'timeout' : denied ? 'permission-denied' : offline ? 'unavailable' : 'read-failed';
      const message = denied
        ? 'You do not have permission to view this profile.'
        : timedOut
          ? 'This profile took too long to load. Check your connection and try again.'
          : offline
            ? 'The profile service is unreachable. Check your connection and try again.'
            : `Could not load this profile (${causeCode || 'unexpected response'}). Please retry.`;
      logger.warn('Profile read failed', {
        userId: String(userId || '').slice(0, 14),
        stage: 'users/{uid}',
        reason,
        causeCode: readFailed?.code || null,
        causeMessage: readFailed?.message || null,
      });
      const error = new Error(message);
      error.code = 'profile/read-failed';
      error.reason = reason;
      error.stage = 'users/{uid}';
      error.retryable = !denied;
      error.cause = readFailed;
      throw error;
    }

    if (!snap || !snap.exists()) {
      // No document exists. Never synthesize an identity: an invented
      // displayName/username/avatar would be indistinguishable from a real
      // profile. Callers receive null and render an explicit not-found state.
      return null;
    }

    const rawData = snap.data();
    const full = { id: snap.id, uid: snap.id, ...rawData };
    if (typeof socialGraphService?._writeCache === 'function' && socialGraphService.rawProfileCache) {
      socialGraphService._writeCache(socialGraphService.rawProfileCache, snap.id, { ...full }, 400);
    }

    const targetUid = resolvedUserId || snap.id || userId;
    const isSelfUser = Boolean((requesterId && (requesterId === userId || requesterId === targetUid)) || options.forSelf === true);
    const isOwner = Boolean(requesterId && (requesterId === userId || requesterId === targetUid));

    const sideReads = (speculativeReads && String(targetUid) === String(userId) && isSelfUser === speculativeIsSelf && isOwner === speculativeIsOwner)
      ? speculativeReads
      : buildParallelReads(targetUid, isSelfUser, isOwner);

    const countersPromise = this._raceTimeout(
      countersManager.apply({
        data: full,
        docPath: `users/${targetUid}`,
        fields: ['followerCount', 'followingCount'],
        scope: 'top',
      }).catch(() => full),
      3000,
      full
    );

    const publicPresencePromise = (requesterId && isOwner)
      ? Promise.resolve(null)
      : this._raceTimeout(
          Promise.resolve(sideReads.relationPromise).then((rel) => {
            if (!canReadPresence(full, targetUid, requesterId, rel)) return null;
            return getDoc(doc(this.firestore, 'user_presence', snap.id)).catch((e) => {
              logger.debug('presence read skipped (scope denied or offline)', { userId: snap.id, error: e?.message });
              return null;
            });
          }),
          3000,
          null
        );

    const [privateSnap, , relationEdge, auth, profileInfoSnap, creatorInfoSnap, ownerPresenceSnap, publicPresenceSnap] = await Promise.all([
      sideReads.privatePromise,
      countersPromise,
      sideReads.relationPromise,
      parallelAuthPromise,
      sideReads.profileInfoPromise,
      sideReads.creatorInfoPromise,
      sideReads.ownerPresencePromise,
      publicPresencePromise,
    ]);

    const presenceSnap = (requesterId && isOwner) ? ownerPresenceSnap : publicPresenceSnap;

    if (privateSnap && privateSnap.exists()) {
      const privateData = privateSnap.data();
      for (const key of PRIVATE_PROFILE_FIELDS) {
        if (privateData[key] !== undefined) full[key] = privateData[key];
      }
    }

    if (profileInfoSnap?.exists?.()) {
      const infoData = profileInfoSnap.data() || {};
      for (const field of IDENTITY_INFO_FIELDS) {
        if (infoData[field] !== undefined) full[field] = infoData[field];
      }
    }
    if (creatorInfoSnap?.exists?.()) {
      const creatorData = creatorInfoSnap.data() || {};
      for (const field of CREATOR_INFO_FIELDS) {
        if (creatorData[field] !== undefined) full[field] = creatorData[field];
      }
    }

    let authUser = null;
    if (auth?.currentUser && (auth.currentUser.uid === targetUid || requesterId === targetUid)) {
      authUser = auth.currentUser;
    }

    // An identity with no stored name, no auth name and no email derives from
    // the real uid prefix — the old 'Member'/'Creator' literal was a fabricated
    // name (N405).
    full.displayName = (full.displayName && !isPlaceholderName(full.displayName))
      ? full.displayName
      : (full.name && !isPlaceholderName(full.name))
        ? full.name
        : (isSelfUser && authUser?.displayName)
          ? authUser.displayName
          : (isSelfUser && full.email ? full.email.split('@')[0] : `user ${String(targetUid).slice(0, 6)}`);

    // Never synthesize a `user_<uid>` handle: `profileReadModel.isPlaceholderHandle`
    // rejects it, so a caller that bypasses the projection would render a fake
    // identity. Leave it empty and let the projection supply a fallback label.
    full.username = (full.username && !full.username.startsWith('user_'))
      ? full.username
      : (isSelfUser && authUser?.email?.split('@')[0])
        ? authUser.email.split('@')[0]
        : (isSelfUser && full.email ? full.email.split('@')[0] : (full.displayName?.toLowerCase().replace(/[^a-z0-9_]/g, '') || ''));

    full.photoURL = this.getAvatarUrl(targetUid, full.displayName || full.username, full.photoURL);

    // Live presence is scope-gated in `user_presence/{uid}` (Spec §42).
    const presenceDoc = presenceSnap && presenceSnap.exists() ? presenceSnap.data() : null;
    const rawLastActive = presenceDoc?.lastActive;
    const lastActiveDate = rawLastActive?.toDate ? rawLastActive.toDate() : (rawLastActive ? new Date(rawLastActive) : null);
    const isRecent = lastActiveDate && (Date.now() - lastActiveDate.getTime() < 5 * 60 * 1000);
    const isActuallyOnline = Boolean(presenceDoc?.isOnline && isRecent);
    full.isOnline = isActuallyOnline;
    full.lastActive = lastActiveDate ? lastActiveDate.toISOString() : null;
    full.presence = {
      isOnline: isActuallyOnline,
      status: isActuallyOnline ? 'online' : 'offline',
      lastActive: lastActiveDate ? lastActiveDate.toISOString() : null
    };

    const metricLikesVal = full.metrics?.likesCount ?? full.metrics?.totalLikes;
    if (full.likesReceived == null && typeof metricLikesVal === 'number' && Number.isFinite(metricLikesVal)) {
      full.likesReceived = Math.max(0, metricLikesVal);
    }

    const relationshipFlags = {};

    // Auto-record active day in server-authoritative ledger for owner (at most once per UTC day)
    if (isOwner) {
      const todayStr = new Date().toISOString().slice(0, 10);
      if (full.lastActiveDay === todayStr) {
        this._markRecordedActiveDay(targetUid, todayStr);
      } else if (!this._hasRecordedActiveDay(targetUid, todayStr)) {
        this._recordActiveDayOnce(targetUid, todayStr);
      }
      if (typeof socialGraphService?.warmSessionSafetyGraph === 'function') {
        void socialGraphService.warmSessionSafetyGraph(targetUid);
      }
    }

    if (relationEdge) {
      relationshipFlags.isBlocking = relationEdge.isBlocking;
      relationshipFlags.isBlockedBy = relationEdge.isBlockedBy;
      relationshipFlags.isBlocked = relationEdge.isBlocked;
      relationshipFlags.isMuted = relationEdge.isMuted;
      relationshipFlags.isRestricted = relationEdge.isRestricted;
      relationshipFlags.isFollowing = relationEdge.isFollowing;
      relationshipFlags.isFollower = relationEdge.isFollower;
      relationshipFlags.isMutualFriend = relationEdge.isMutualFriend;
      relationshipFlags.requestStatus = relationEdge.requestStatus || null;
      relationshipFlags.relationshipResolved = true;
    }

    // Single decision: the engine resolves capabilities from the relation,
    // privacy contracts and safety state; projectProfileForViewer applies it
    // exactly once. This replaces the previous hand-rolled masking that could
    // diverge from the engine (N007/N018).
    const capabilities = resolveCapabilities({
      viewer: requesterId ? { uid: requesterId } : null,
      target: { ...full, uid: targetUid, id: targetUid },
      relationship: { isOwner, ...relationshipFlags },
      viewAs: isOwner ? viewAs : null
    });

    // Use the *simulated* owner flag, not the real viewer: an owner previewing
    // "view as public" must see the same masked projection a stranger sees.
    const projectedProfile = projectProfileForViewer(full, capabilities, { isOwner: capabilities.isOwner === true });
    // Cache only uid-addressed reads (never mutable @username keys). Keying by
    // resolvedUserId + requesterId + viewAs warms subsequent UID lookups after
    // a handle resolution while preventing cross-viewer projection leaks.
    if (resolvedUserId) {
      const resolvedCacheKey = requesterId
        ? `profile_${resolvedUserId}_${requesterId}_${viewAs || 'normal'}`
        : `profile_${resolvedUserId}`;
      this.cache.set(resolvedCacheKey, { data: projectedProfile, timestamp: Date.now() });
    }
    return projectedProfile;
      }
    );
  }

  /**
   * Read the owner-only contact/payment document for a user. Only ever called
   * for the signed-in user themselves; Firestore rules deny any other caller.
   */
  async getPrivateProfile(userId) {
    if (!userId) return null;
    const cacheKey = `private_${userId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < 60000)) {
      return cached.data;
    }
    const existing = this.inFlightRequests.get(cacheKey);
    if (existing) return existing;

    const req = (async () => {
      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      try {
        const snap = await getDoc(doc(this.firestore, PRIVATE_PROFILE_COLLECTION, userId));
        const data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        if (data) {
          this.cache.set(cacheKey, { data, timestamp: Date.now() });
        }
        return data;
      } catch (e) {
        logger.warn('getPrivateProfile failed', { userId, error: e?.message });
        // The owner-only document being unreadable is not "no payment/contact
        // data"; a null makes the wallet/settings screen look empty.
        throw e;
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, req);
    return req;
  }

  /**
   * Read the scope-gated extended identity document (`users/{uid}/profile_info/details`).
   * Used alongside `getPrivateProfile` so Bio, tagline, links, and location hydrate cleanly.
   */
  async getIdentityInfo(userId) {
    if (!userId) return null;
    const cacheKey = `identity_${userId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < 60000)) {
      return cached.data;
    }
    const existing = this.inFlightRequests.get(cacheKey);
    if (existing) return existing;

    const req = (async () => {
      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      try {
        const snap = await getDoc(doc(this.firestore, 'users', userId, 'profile_info', 'details'));
        const data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
        if (data) {
          this.cache.set(cacheKey, { data, timestamp: Date.now() });
        }
        return data;
      } catch (e) {
        // A denied scope is a legitimate "no identity card for this viewer".
        // Any other read failure must not masquerade as an empty profile.
        if (String(e?.code || '').includes('permission-denied')) {
          logger.debug('getIdentityInfo denied by scope', { userId });
          return null;
        }
        logger.warn('getIdentityInfo failed', { userId, error: e?.message });
        throw e;
      } finally {
        this.inFlightRequests.delete(cacheKey);
      }
    })();

    this.inFlightRequests.set(cacheKey, req);
    return req;
  }

  /**
   * Canonical friendship check: two users are friends when they follow each
   * other. `areFriends` (public) delegates here so both paths cannot drift.
   */
  async areFriends(userIdA, userIdB) {
    if (!userIdA || !userIdB || userIdA === userIdB) return false;
    await this._ensureInitialized();
    // Resolve both directions through the graph spine: a legacy follow row at
    // an arbitrary document id is still a real edge, and a deterministic
    // point read would report the pair as strangers.
    const edge = await socialGraphService.getRelationship(userIdA, userIdB);
    return Boolean(edge?.isMutualFriend || (edge?.isFollowing && edge?.isFollower));
  }

  async _areMutualFriends(userA, userB) {
    return this.areFriends(userA, userB);
  }

  async createUserProfile(userId, profileData) {
    await this._ensureInitialized();
    const { doc, setDoc, serverTimestamp, runTransaction } = await import('firebase/firestore');

    let username;
    let usernameProvided = false;
    // Passing a `username` is normal on creation. Renaming an *existing*
    // profile requires the explicit flag, so a retried pending-profile
    // recovery cannot replace the handle the user already chose.
    const allowExistingRename = profileData.allowUsernameChange === true;
    if (profileData.username && profileData.username.trim()) {
      username = profileData.username.toLowerCase().trim();
      usernameProvided = true;
      // Existing users may retain their own reserved handle. Excluding the
      // current uid prevents setup from generating a new username on every save.
      const check = await this.checkUsernameAvailability(username, userId);
      if (!check.available) {
        username = await this.generateUniqueUsername(username);
      }
    } else {
      const isRelay = /@privaterelay\.appleid\.com$/i.test(String(profileData.email || ''));
      const safeEmailLocal = !isRelay ? profileData.email?.split('@')[0] : '';
      const base = profileData.displayName?.toLowerCase().replace(/[^a-z0-9]/g, '') ||
                   safeEmailLocal?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'citizen';
      username = await this.generateUniqueUsername(base);
    }

    const defaultAvatar = this.getAvatarUrl(userId, profileData.displayName || username, null);

    const sanitise = (str) => (str || '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '');

    const profile = {
      uid: userId,
      username,
      usernameLower: username.toLowerCase(),
      email: profileData.email || '',
      displayName: sanitise(profileData.displayName || ''),
      displayNameLower: sanitise(profileData.displayName || '').toLowerCase(),
      firstName: sanitise(profileData.firstName || ''),
      lastName: sanitise(profileData.lastName || ''),
      phoneNumber: profileData.phoneNumber || '',
      photoURL: profileData.photoURL || defaultAvatar,
      bio: sanitise(profileData.bio || ''),
      website: sanitise(profileData.website || ''),
      location: sanitise(profileData.location || ''),
      ...(profileData.country ? { country: sanitise(profileData.country) } : {}),
      ...(profileData.state ? { state: sanitise(profileData.state) } : {}),
      ...(profileData.city ? { city: sanitise(profileData.city) } : {}),
      locationPrivacy: ['public', 'country_only', 'hidden'].includes(profileData.locationPrivacy)
        ? profileData.locationPrivacy
        : 'public',
      ...(profileData.gender ? { gender: sanitise(profileData.gender) } : {}),
      ...(profileData.dob && typeof profileData.dob === 'object' ? { dob: profileData.dob } : {}),
      publicKey: profileData.publicKey || null,

      followerCount: 0,
      followingCount: 0,
      friendCount: 0,
      postCount: 0,
      coins: NEW_USER_DEFAULTS.coins,
      // `totalEarned` is not seeded (no server writer maintains a lifetime
      // earnings counter — N320 class). Absent renders as unknown, not 0.
      level: NEW_USER_DEFAULTS.level,
      experience: NEW_USER_DEFAULTS.experience,
      experienceToNextLevel: NEW_USER_DEFAULTS.experienceToNextLevel,
      reputation: NEW_USER_DEFAULTS.reputation,
      isCreator: NEW_USER_DEFAULTS.isCreator,

      authProvider: profileData.authProvider || 'email',
      isProfileComplete: profileData.isProfileComplete !== undefined ? !!profileData.isProfileComplete : false,
      accountStatus: NEW_USER_DEFAULTS.accountStatus,
      isVerified: NEW_USER_DEFAULTS.isVerified,
      isPrivate: false,
      // Live presence (isOnline/lastActive) lives in `user_presence/{uid}` so the
      // rules can gate it by the `presence` privacy scope; the world-readable
      // `users/{uid}` doc must not carry it (N321). Seeded below.

      metadata: {
        hasCustomAvatar: !!profileData.photoURL,
        avatarGeneratedAt: serverTimestamp(),
        avatarVersion: 'professional_v1',
        usernameProvided,
        usernameGeneratedAt: serverTimestamp()
      },

      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLogin: serverTimestamp(),
      profileCompletedAt: profileData.isProfileComplete ? serverTimestamp() : null,
      emailVerified: Boolean(profileData.emailVerified),
      phoneVerified: Boolean(profileData.phoneVerified)
    };
    profile.searchTokens = buildUserSearchTokens(profile, {
      includeIdentity: ['everyone', 'public'].includes(String(profile.privacy?.profileInfo || 'EVERYONE').toLowerCase()),
      includeCreatorInfo: ['everyone', 'public'].includes(String(profile.privacy?.creatorInfo || 'EVERYONE').toLowerCase()),
    });

    // The users_private rules compare these booleans against ID-token claims,
    // not the User object's potentially stale metadata. Refresh and read the
    // claims before the transaction or recently verified accounts can receive
    // permission-denied while completing SetupProfile.
    let liveAuthUser = null;
    const refreshLiveAuthClaims = async () => {
      const firebase = await import('../firebase/firebase.js');
      const auth = await firebase.getAuthInstance();
      if (auth?.currentUser && auth.currentUser.uid === userId) {
        liveAuthUser = auth.currentUser;
        await liveAuthUser.reload?.().catch(logIgnored('src/services/userService.js:908'));
        if (typeof liveAuthUser.getIdToken === 'function') {
          await liveAuthUser.getIdToken(true);
        }
        if (typeof liveAuthUser.getIdTokenResult === 'function') {
          const tokenResult = await liveAuthUser.getIdTokenResult(true);
          const claims = tokenResult?.claims || {};
          profile.emailVerified = claims.email_verified === true;
          profile.phoneVerified = typeof claims.phone_number === 'string' && claims.phone_number.length > 0;
        } else {
          profile.emailVerified = Boolean(liveAuthUser.emailVerified);
          profile.phoneVerified = Boolean(liveAuthUser.phoneNumber);
        }
        if (!profile.email && liveAuthUser.email) profile.email = liveAuthUser.email;
        if (!profile.phoneNumber && liveAuthUser.phoneNumber) profile.phoneNumber = liveAuthUser.phoneNumber;
      }
    };

    try {
      await refreshLiveAuthClaims();
    } catch (refreshError) {
      logger.error('Auth token refresh failed before profile transaction', {
        userId, code: refreshError?.code || null, error: refreshError?.message || 'unknown',
      });
      if (liveAuthUser) {
        const error = new Error('Your sign-in session could not be refreshed. Sign in again, then complete your profile.');
        error.code = 'auth/session-refresh-failed';
        error.cause = refreshError;
        throw error;
      }
    }

    const userDoc = doc(this.firestore, 'users', userId);
    const privateDoc = doc(this.firestore, PRIVATE_PROFILE_COLLECTION, userId);
    const presenceDoc = doc(this.firestore, 'user_presence', userId);
    const profileInfoDoc = doc(this.firestore, 'users', userId, 'profile_info', 'details');
    const creatorInfoDoc = doc(this.firestore, 'users', userId, 'profile_info', 'creator');
    let resolvedUsername = username;

    const runCreateTransaction = async () => {
      // Split the payload after each claim sync: PII (email, phone, verification
      // flags, coins) goes to users_private/{uid}, while users/{uid} stays PII-free.
      const { publicFields, privateFields } = splitProfileFields(profile);
      const identityFields = {};
      for (const field of PROFILE_IDENTITY_FIELDS) {
        if (publicFields[field] !== undefined) {
          identityFields[field] = publicFields[field];
          delete publicFields[field];
        }
      }
      const creatorFields = {};
      for (const field of PROFILE_CREATOR_FIELDS) {
        if (publicFields[field] !== undefined) {
          creatorFields[field] = publicFields[field];
          delete publicFields[field];
        }
      }

      await runTransaction(this.firestore, async (transaction) => {
        // Execute ALL reads first before any writes
        const existingUser = await transaction.get(userDoc);
        const existingPrivate = await transaction.get(privateDoc);
        const existingPresence = await transaction.get(presenceDoc);

        const rawOldUsername = existingUser.exists() ? String(existingUser.data()?.username || '').toLowerCase().trim() : '';
        // A profile-creation retry must never rename an existing account. The
        // generated `username` is only a fallback for a brand-new profile; an
        // existing user keeps their handle unless the caller explicitly asked
        // to change it (`usernameProvided`).
        const effectiveUsername = (existingUser.exists() && !usernameProvided)
          ? (rawOldUsername || username)
          : username;
        resolvedUsername = effectiveUsername;
        const effectiveUsernameDoc = doc(this.firestore, 'usernames', effectiveUsername);
        const existingUsername = await transaction.get(effectiveUsernameDoc);
        const oldUsernameDoc = (rawOldUsername && rawOldUsername !== effectiveUsername && /^[a-z0-9._]+$/.test(rawOldUsername))
          ? doc(this.firestore, 'usernames', rawOldUsername)
          : null;
        const existingOldUsernameSnap = oldUsernameDoc ? await transaction.get(oldUsernameDoc) : null;

        if (existingUsername.exists() && existingUsername.data()?.userId !== userId) {
          throw new Error(`Username "${effectiveUsername}" is already taken. Please choose another one.`);
        }

        // Execute writes only after all reads have completed
        if (existingUser.exists()) {
          const existingData = existingUser.data() || {};
          // Completion is monotonic through `createUserProfile`: a retry with a
          // stale `isProfileComplete: false` must not send a finished user back
          // to onboarding.
          const isComplete = Boolean(existingData.isProfileComplete) || profileData.isProfileComplete === true;
          const userUpdate = {
            updatedAt: serverTimestamp(),
            isProfileComplete: isComplete,
          };
          if (isComplete && !existingData.profileCompletedAt) {
            userUpdate.profileCompletedAt = serverTimestamp();
          }
          if (publicFields.displayName !== undefined && publicFields.displayName) {
            userUpdate.displayName = publicFields.displayName;
            userUpdate.displayNameLower = String(publicFields.displayName).toLowerCase();
          }
          // Keep an existing handle on a retry; fill it only when the account
          // has none yet or the caller explicitly requested a change.
          if (allowExistingRename || !existingData.username) {
            userUpdate.username = effectiveUsername;
            userUpdate.usernameLower = String(effectiveUsername).toLowerCase();
          }
          if (publicFields.photoURL !== undefined && publicFields.photoURL) userUpdate.photoURL = publicFields.photoURL;
          const mergedForTokens = {
            ...existingData,
            ...publicFields,
            ...identityFields,
            username: effectiveUsername,
          };
          userUpdate.searchTokens = buildUserSearchTokens(mergedForTokens, {
            includeIdentity: ['everyone', 'public'].includes(String(mergedForTokens.privacy?.profileInfo || 'EVERYONE').toLowerCase()),
            includeCreatorInfo: ['everyone', 'public'].includes(String(mergedForTokens.privacy?.creatorInfo || 'EVERYONE').toLowerCase()),
          });
          if (oldUsernameDoc && existingOldUsernameSnap?.exists() && existingOldUsernameSnap.data()?.userId === userId) {
            transaction.delete(oldUsernameDoc);
          }
          transaction.update(userDoc, userUpdate);
        } else {
          transaction.set(userDoc, {
            ...publicFields,
            username: effectiveUsername,
            usernameLower: String(effectiveUsername).toLowerCase(),
          });
        }
        if (Object.keys(identityFields).length > 0) {
          transaction.set(profileInfoDoc, { ...identityFields, updatedAt: serverTimestamp() }, { merge: true });
        }
        if (Object.keys(creatorFields).length > 0) {
          transaction.set(creatorInfoDoc, { ...creatorFields, updatedAt: serverTimestamp() }, { merge: true });
        }

        const safePrivateData = {
          updatedAt: serverTimestamp()
        };
        if (privateFields.email !== undefined) safePrivateData.email = privateFields.email;
        if (privateFields.phoneNumber !== undefined) safePrivateData.phoneNumber = privateFields.phoneNumber;

        if (existingPrivate.exists()) {
          const curPriv = existingPrivate.data() || {};
          if (privateFields.emailVerified !== undefined && Boolean(privateFields.emailVerified) !== Boolean(curPriv.emailVerified)) {
            safePrivateData.emailVerified = Boolean(privateFields.emailVerified);
          }
          if (privateFields.phoneVerified !== undefined && Boolean(privateFields.phoneVerified) !== Boolean(curPriv.phoneVerified)) {
            safePrivateData.phoneVerified = Boolean(privateFields.phoneVerified);
          }
          transaction.update(privateDoc, safePrivateData);
        } else {
          if (privateFields.emailVerified !== undefined) safePrivateData.emailVerified = Boolean(privateFields.emailVerified);
          if (privateFields.phoneVerified !== undefined) safePrivateData.phoneVerified = Boolean(privateFields.phoneVerified);
          const seed = { uid: userId, ...safePrivateData };
          if (privateFields.coins !== undefined) seed.coins = privateFields.coins;
          transaction.set(privateDoc, seed);
        }

        if (existingUsername.exists()) {
          transaction.update(effectiveUsernameDoc, {
            userId,
            username: effectiveUsername,
            updatedAt: serverTimestamp()
          });
        } else {
          transaction.set(effectiveUsernameDoc, {
            userId,
            username: effectiveUsername,
            createdAt: serverTimestamp()
          });
        }

        if (existingPresence.exists()) {
          transaction.update(presenceDoc, {
            isOnline: true,
            lastActive: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          transaction.set(presenceDoc, {
            isOnline: true,
            lastActive: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      });
    };

    try {
      await runCreateTransaction();
    } catch (txErr) {
      const isPermissionDenied =
        txErr?.code === 'permission-denied' ||
        String(txErr?.message || '').toLowerCase().includes('permission');
      if (!isPermissionDenied || !liveAuthUser) {
        throw txErr;
      }
      logger.warn('Retrying createUserProfile transaction after fresh ID token refresh', { userId });
      await refreshLiveAuthClaims().catch(logIgnored('src/services/userService.js:1058'));
      await runCreateTransaction();
    }

    // Non-critical side document (outside transaction).
    const settingsDoc = doc(this.firestore, 'user_settings', userId);
    await setDoc(settingsDoc, {
      userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    }, { merge: true }).catch((e) => logger.warn('Default settings seed failed', { userId, error: e?.message }));

    const prefsDoc = doc(this.firestore, 'user_preferences', userId);
    await setDoc(prefsDoc, {
      muted: false, blockedTypes: [], priorityMap: {}, soundEnabled: true, vibrationEnabled: true,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    }, { merge: true }).catch((e) => {
      logger.debug('Default notification preferences write failed', { userId, error: e?.message });
    });

    this.avatarCache.set(`avatar_${userId}`, profile.photoURL);
    this._invalidateUserCache(userId, { preserveSafety: true, invalidateSearch: true });

    try {
      const { useProfileStore } = await import('../store/profileStore.js');
      useProfileStore.getState().loadProfile(userId, userId, { force: true });
    } catch (e) {
      logger.warn('Profile store sync after create failed', { userId, error: e?.message });
    }

      import('./referralService.js')
        .then(({ recordReferralIfEligible }) => recordReferralIfEligible(userId))
        .catch((e) => logger.debug('Referral attribution deferred', { userId, error: e?.message }));
      import('./userEventService.js')
        .then(({ getUserEventService }) => getUserEventService().record('account_created', { userId }))
        .catch((e) => logger.debug('Account event write skipped', { userId, error: e?.message }));
      import('./productAnalyticsService.js')
        .then(({ recordProductEvent }) => {
          void recordProductEvent('registration_completed', { targetId: userId });
          void recordProductEvent('profile_completed', { targetId: userId });
        })
        .catch((e) => logger.debug('Product registration event skipped', { userId, error: e?.message }));

      return {
        success: true,
        profile: { ...profile, username: resolvedUsername, usernameLower: String(resolvedUsername).toLowerCase() },
        username: resolvedUsername,
      };
  }

  async updateUserProfile(userId, updates) {
    await this._ensureInitialized();
    const { doc, updateDoc, serverTimestamp, runTransaction, deleteField } = await import('firebase/firestore');

    // Run schema validation and sanitization
    const validation = validateProfileUpdate(updates, { partialPrivacy: true });
    if (!validation.valid) {
      throw new Error(`Profile validation failed: ${validation.errors.join(', ')}`);
    }

    const sanitizedUpdates = { ...validation.sanitized };
    if (sanitizedUpdates.privacy) {
      // Merge onto the stored map so a single-scope change keeps every other
      // scope. Writing the partial map would reset unmentioned scopes to their
      // defaults and re-index fields the user had hidden.
      const storedProfile = await this.getUserProfile(userId, userId).catch(() => null);
      sanitizedUpdates.privacy = {
        ...(storedProfile?.privacy || {}),
        ...sanitizedUpdates.privacy,
      };
    }

    let resolvedRenamedUsername = null;

    if (updates.username) {
      const newUsername = updates.username.toLowerCase().trim();
      const { MIN_LENGTH, MAX_LENGTH, PATTERN } = PROFILE_CONSTRAINTS.USERNAME;
      if (
        newUsername.length < MIN_LENGTH ||
        newUsername.length > MAX_LENGTH ||
        !PATTERN.test(newUsername)
      ) {
        throw new Error(
          `Username must be ${MIN_LENGTH}-${MAX_LENGTH} characters using only letters, numbers, dots, and underscores`
        );
      }
      const oldUsername = await this._getCurrentUsername(userId);
      if (oldUsername !== newUsername) {
        const check = await this.checkUsernameAvailability(newUsername, userId);
        if (!check.available) throw new Error(`Username "${newUsername}" not available`);

        const userDoc = doc(this.firestore, 'users', userId);
        const newDoc = doc(this.firestore, 'usernames', newUsername);
        const oldDoc = oldUsername ? doc(this.firestore, 'usernames', oldUsername) : null;
        const prevDoc = oldUsername ? doc(this.firestore, 'previous_usernames', oldUsername) : null;
        await runTransaction(this.firestore, async (transaction) => {
          // Execute ALL reads before any writes
          const snap = await transaction.get(newDoc);
          const oldSnap = oldDoc ? await transaction.get(oldDoc) : null;
          const prevSnap = prevDoc ? await transaction.get(prevDoc) : null;

          if (snap.exists() && snap.data()?.userId !== userId) {
            throw new Error(`Username "${newUsername}" taken.`);
          }
          if (oldUsername && oldDoc && prevDoc && oldSnap?.exists() && oldSnap.data()?.userId === userId) {
            if (!prevSnap?.exists()) {
              transaction.set(prevDoc, {
                userId,
                oldUsername,
                currentUsername: newUsername,
                replacedAt: serverTimestamp()
              });
            }
            transaction.delete(oldDoc);
          }
          if (snap.exists()) {
            transaction.update(newDoc, { userId, username: newUsername, updatedAt: serverTimestamp() });
          } else {
            transaction.set(newDoc, { userId, username: newUsername, updatedAt: serverTimestamp() });
          }
          transaction.update(userDoc, {
            username: newUsername,
            usernameLower: newUsername.toLowerCase(),
            updatedAt: serverTimestamp(),
            'metadata.usernameUpdatedAt': serverTimestamp(),
          });
        });
        resolvedRenamedUsername = newUsername;
        // The availability cache answers per username; a rename frees the old
        // one and claims the new one immediately.
        if (oldUsername) this.usernameCache.delete(oldUsername);
        this.usernameCache.set(newUsername, { available: false, userId, timestamp: Date.now() });
        delete sanitizedUpdates.username;
      }
    }

    const resetAvatarRequested = sanitizedUpdates.photoURL === '';
    if (resetAvatarRequested) {
      const current = await this.getUserProfile(userId, userId);
      const resetAvatar = this.getAvatarUrl(userId, sanitizedUpdates.displayName || current?.displayName || current?.username, null);
      sanitizedUpdates.photoURL = resetAvatar;
      sanitizedUpdates['metadata.hasCustomAvatar'] = false;
      sanitizedUpdates['metadata.avatarUpdatedAt'] = serverTimestamp();
      this.avatarCache.set(`avatar_${userId}`, resetAvatar);
    } else if (sanitizedUpdates.photoURL) {
      sanitizedUpdates['metadata.hasCustomAvatar'] = true;
      sanitizedUpdates['metadata.avatarUpdatedAt'] = serverTimestamp();
      this.avatarCache.delete(`avatar_${userId}`);
    } else if (sanitizedUpdates.displayName) {
      const current = await this.getUserProfile(userId, userId);
      if (current && !current.metadata?.hasCustomAvatar) {
        const newAvatar = this.getAvatarUrl(userId, sanitizedUpdates.displayName, null);
        sanitizedUpdates.photoURL = newAvatar;
        sanitizedUpdates['metadata.hasCustomAvatar'] = false;
        sanitizedUpdates['metadata.avatarGeneratedAt'] = serverTimestamp();
        this.avatarCache.set(`avatar_${userId}`, newAvatar);
      }
    }

    const SEARCHABLE_USER_KEYS = [
      'username', 'displayName', 'firstName', 'lastName', 'bio',
      'location', 'country', 'state', 'city', 'locationPrivacy',
      'profession', 'creatorCategory', 'privacy', 'inquiriesEmail', 'tipMessage',
    ];
    const touchesSearchable = Boolean(resolvedRenamedUsername) || SEARCHABLE_USER_KEYS.some((k) => sanitizedUpdates[k] !== undefined);
    let searchTokensUpdate = null;
    if (touchesSearchable) {
      const existingProfile = await this.getUserProfile(userId, userId).catch(() => null);
      const mergedForTokens = {
        ...(existingProfile || {}),
        ...sanitizedUpdates,
        ...(resolvedRenamedUsername ? { username: resolvedRenamedUsername } : {}),
      };
      searchTokensUpdate = buildUserSearchTokens(mergedForTokens, {
        includeIdentity: ['everyone', 'public'].includes(String(mergedForTokens.privacy?.profileInfo || 'EVERYONE').toLowerCase()),
        includeCreatorInfo: ['everyone', 'public'].includes(String(mergedForTokens.privacy?.creatorInfo || 'EVERYONE').toLowerCase()),
      });
    }

    const userRef = doc(this.firestore, 'users', userId);
    const profileInfoRef = doc(this.firestore, 'users', userId, 'profile_info', 'details');
    const creatorInfoRef = doc(this.firestore, 'users', userId, 'profile_info', 'creator');
    const identityUpdates = {};
    const creatorUpdates = {};
    const publicUpdates = { ...sanitizedUpdates };
    for (const field of PROFILE_IDENTITY_FIELDS) {
      if (publicUpdates[field] !== undefined) {
        identityUpdates[field] = publicUpdates[field];
        delete publicUpdates[field];
      }
    }
    for (const field of PROFILE_CREATOR_FIELDS) {
      if (publicUpdates[field] !== undefined) {
        creatorUpdates[field] = publicUpdates[field];
        delete publicUpdates[field];
      }
    }
    // The identity card is a scope-gated subdocument; `users/{uid}` stays free
    // of it so a raw getDoc cannot bypass `profile.privacy.profileInfo`.
    if (Object.keys(identityUpdates).length > 0) {
      const { setDoc } = await import('firebase/firestore');
      const identityWrites = {};
      for (const [field, value] of Object.entries(identityUpdates)) {
        // An explicit clear (hidden/country-only location) deletes the field.
        identityWrites[field] = value === null ? deleteField() : value;
      }
      await setDoc(profileInfoRef, { ...identityWrites, updatedAt: serverTimestamp() }, { merge: true });
    }
    if (Object.keys(creatorUpdates).length > 0) {
      const { setDoc } = await import('firebase/firestore');
      const creatorWrites = {};
      for (const [field, value] of Object.entries(creatorUpdates)) {
        creatorWrites[field] = value === null ? deleteField() : value;
      }
      await setDoc(creatorInfoRef, { ...creatorWrites, updatedAt: serverTimestamp() }, { merge: true });
    }

    if (typeof publicUpdates.displayName === 'string') {
      publicUpdates.displayNameLower = publicUpdates.displayName.toLowerCase();
    }
    if (typeof publicUpdates.username === 'string') {
      publicUpdates.usernameLower = publicUpdates.username.toLowerCase();
    }

    const updatePayload = {
      ...publicUpdates,
      ...(searchTokensUpdate ? { searchTokens: searchTokensUpdate } : {}),
      updatedAt: serverTimestamp()
      // `lastActive` is intentionally NOT written here — presence lives in
      // `user_presence/{uid}` (see updateLastActive) so the `presence` scope can
      // be enforced by the rules (N321).
    };
    if (Object.keys(publicUpdates).length > 0 || searchTokensUpdate) {
      await updateDoc(userRef, updatePayload);
    }

    // Keep Firebase Auth current user in sync if displayName or short http(s) photoURL changed
    try {
      const firebase = await import('../firebase/firebase.js');
      const auth = await firebase.getAuthInstance();
      if (auth?.currentUser && auth.currentUser.uid === userId && (sanitizedUpdates.displayName || sanitizedUpdates.photoURL !== undefined)) {
        const { updateProfile } = await import('firebase/auth');
        const authPatch = {};
        if (sanitizedUpdates.displayName) authPatch.displayName = sanitizedUpdates.displayName;
        // A reset replaced `photoURL` with a generated data URI, so comparing
        // the sanitized value can never detect it. Clear the Auth photoURL so
        // avatar consumers reading `auth.currentUser` fall back instead of
        // keeping the removed custom image.
        if (resetAvatarRequested) {
          authPatch.photoURL = '';
        } else if (sanitizedUpdates.photoURL && /^https?:\/\//i.test(sanitizedUpdates.photoURL) && sanitizedUpdates.photoURL.length < 1800) {
          authPatch.photoURL = sanitizedUpdates.photoURL;
        }
        if (Object.keys(authPatch).length > 0) {
          await updateProfile(auth.currentUser, authPatch);
        }
      }
    } catch (authSyncErr) {
      logger.warn('Firebase Auth profile sync failed (non-blocking)', { error: authSyncErr?.message });
    }

    if (sanitizedUpdates.photoURL === '') {
      this.avatarCache.delete(`avatar_${userId}`);
    } else if (sanitizedUpdates.photoURL && /^https?:\/\//i.test(sanitizedUpdates.photoURL)) {
      this.avatarCache.set(`avatar_${userId}`, sanitizedUpdates.photoURL);
    }

    const storeUpdates = {
      ...sanitizedUpdates,
      ...(resolvedRenamedUsername ? { username: resolvedRenamedUsername } : {}),
    };
    if ('metadata.hasCustomAvatar' in storeUpdates) {
      delete storeUpdates['metadata.hasCustomAvatar'];
    }
    if ('metadata.avatarUpdatedAt' in storeUpdates) {
      delete storeUpdates['metadata.avatarUpdatedAt'];
    }
    if ('metadata.avatarGeneratedAt' in storeUpdates) {
      delete storeUpdates['metadata.avatarGeneratedAt'];
    }
    if (sanitizedUpdates.locationCoordinates === null) {
      delete storeUpdates.locationCoordinates;
    }

    let resolvedStoreProfile = null;
    try {
      const { useProfileStore, patchCachedProfile } = await import('../store/profileStore.js');
      patchCachedProfile(userId, storeUpdates);
      const storeProfile = useProfileStore.getState().profile;
      if (storeProfile && (storeProfile.id === userId || storeProfile.uid === userId)) {
        resolvedStoreProfile = { ...storeProfile, ...storeUpdates };
        useProfileStore.setState((state) => ({
          profile: { ...(state.profile || {}), ...storeUpdates }
        }));
      }
    } catch (e) {
      logger.warn('Profile store sync after update failed', { userId, error: e?.message });
    }

    let resolvedAppUser = null;
    try {
      const { useAppStore } = await import('../store/appStore.js');
      const appUser = useAppStore.getState().currentUser;
      if (appUser && (appUser.uid === userId || appUser.id === userId)) {
        resolvedAppUser = { ...appUser, ...storeUpdates };
        useAppStore.getState().setCurrentUser(resolvedAppUser);
      }
    } catch (e) {
      logger.debug('App store sync after update skipped', { userId, error: e?.message });
    }

    try {
      const { readWarmProfile, writeWarmProfile } = await import('../utils/localContentCache.js');
      const existingWarm = readWarmProfile(userId);
      const warmBase = (existingWarm && (existingWarm.uid === userId || existingWarm.id === userId))
        ? existingWarm
        : (resolvedStoreProfile || resolvedAppUser || null);
      if (warmBase) {
        writeWarmProfile(userId, { ...warmBase, ...storeUpdates, uid: userId, id: userId });
      }
    } catch (e) {
      logger.debug('Warm profile sync after update skipped', { userId, error: e?.message });
    }

    const touchedPrivacy = typeof sanitizedUpdates.isPrivate === 'boolean' || 'privacy' in sanitizedUpdates;
    this._invalidateUserCache(userId, {
      preserveSafety: true,
      skipFeedInvalidation: !touchedPrivacy,
      emitConnectionsMutated: touchedPrivacy,
      invalidateSearch: true,
    });

    // Toggling privacy must rewrite the denormalised flag on the author's
    // existing posts, or a newly-private account's history stays world-readable
    // (and a newly-public one stays unreadable). Best-effort: the profile write
    // already succeeded, so a failure here must not fail the whole update.
    if (typeof sanitizedUpdates.isPrivate === 'boolean') {
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        await callFunction(FUNCTIONS.PROPAGATE_POST_PRIVACY, {});
      } catch (propagationErr) {
        logger.warn('Post privacy propagation failed (non-blocking)', { error: propagationErr?.message });
      }
    }

    return { success: true, updatedFields: storeUpdates };
  }

  /**
   * Submit an application for creator / civic verification.
   * Stored in creator_verifications collection for admin review.
   */
  async submitVerificationApplication(userId, applicationData = {}) {
    if (!userId) throw new Error('User ID is required');
    await this._ensureInitialized();
    const { collection, addDoc, serverTimestamp, query, where, limit, getDocs } = await import('firebase/firestore');

    // Check if an existing pending application exists
    try {
      const snap = await getDocs(
        query(
          collection(this.firestore, 'creator_verifications'),
          where('userId', '==', userId),
          where('status', '==', 'pending'),
          limit(1)
        )
      );
      if (!snap.empty) {
        return { success: false, error: 'You already have a pending verification application under review.' };
      }
    } catch (e) {
      // Best-effort duplicate check; log so a broken read is diagnosable
      // rather than silently allowing a second application.
      logger.warn('Pending verification check failed', { userId, error: e?.message });
    }

    const docData = {
      userId,
      applicantName: applicationData.applicantName || applicationData.displayName || null,
      username: applicationData.username || '',
      category: applicationData.category || null,
      reason: applicationData.reason || '',
      portfolioLink: applicationData.portfolioLink || applicationData.website || '',
      ...(applicationData.verificationDocumentPath
        ? {
            verificationDocumentPath: String(applicationData.verificationDocumentPath),
            verificationDocumentMime: applicationData.verificationDocumentMime
              ? String(applicationData.verificationDocumentMime)
              : null,
            verificationDocumentName: applicationData.verificationDocumentName
              ? String(applicationData.verificationDocumentName).slice(0, 140)
              : null,
          }
        : {}),
      // An unknown follower count stays null so the review queue shows
      // "unavailable" instead of a fabricated 0 for a profile that never loaded.
      followerCount: applicationData.followerCount == null ? null : Number(applicationData.followerCount),
      level: Number(applicationData.level) || null,
      status: 'pending',
      submittedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    const docRef = await addDoc(collection(this.firestore, 'creator_verifications'), docData);
    return { success: true, applicationId: docRef.id };
  }

  /**
   * Fetch current verification application status for a user.
   */
  async getVerificationApplication(userId) {
    if (!userId) return null;
    await this._ensureInitialized();
    const { collection, query, where, limit, getDocs } = await import('firebase/firestore');
    try {
      const snap = await getDocs(
        query(
          collection(this.firestore, 'creator_verifications'),
          where('userId', '==', userId),
          limit(5)
        )
      );
      if (snap.empty) return null;
      const apps = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const pending = apps.find(a => a.status === 'pending');
      return pending || apps[0] || null;
    } catch (e) {
      logger.warn('Failed to get verification application', { userId, error: e?.message });
      // A failed read is not "no application"; the screen would offer a fresh
      // application to someone who already has a pending one.
      throw e;
    }
  }

  async _getCurrentUsername(userId) {
    const profile = await this.getUserProfile(userId, userId);
    if (!profile) throw new Error('User not found');
    return profile.username;
  }

  async isProfileComplete(userId) {
    const profile = await this.getUserProfile(userId);
    if (!profile) return false;
    return profile.isProfileComplete === true || !!(profile.displayName?.trim() && profile.username?.trim());
  }

  async addCoins(userId, amount, reason = 'reward') {
    await this._ensureInitialized();
    const result = await monetizationAddCoins(userId, amount, reason, { source: 'user_service' });
    if (!result.success) throw new Error(result.error || 'Monetization service failed');
    this._invalidateUserCache(userId, { preserveSafety: true, skipFeedInvalidation: true, emitConnectionsMutated: false });
    return { success: true };
  }

  async _assertNotBlocked(userA, userB) {
    if (!userA || !userB || userA === userB) return;
    await this._ensureInitialized();
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    const edge = typeof graph.getBlockStatus === 'function'
      ? await graph.getBlockStatus(userA, userB)
      : await graph.getRelationship(userA, userB);
    if (edge.isBlocking) throw new Error('You have blocked this user');
    if (edge.isBlockedBy) throw new Error('Blocked by user');
  }

  /**
   * True when either direction of a block edge exists between the pair.
   * A graph read error propagates: the consent writes run this inside their
   * transaction, so the transaction aborts and mints no edge — failing closed
   * without writing a destructive terminal status on a transient read blip.
   */
  async _isBlockedPair(userA, userB) {
    if (!userA || !userB || userA === userB) return false;
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const graph = getSocialGraphService();
    const edge = typeof graph.getBlockStatus === 'function'
      ? await graph.getBlockStatus(userA, userB)
      : await graph.getRelationship(userA, userB);
    return Boolean(edge.isBlocking || edge.isBlockedBy);
  }

  /**
   * A follow edge is logically unique per ordered pair, but older clients could
   * write it at an arbitrary document id. The deterministic point read cannot
   * see those legacy rows, so resolve the pair with one bounded query before
   * creating a new edge. The query shape matches the `follows` list rule
   * (`followerId == uid()`).
   */
  async _findFollowEdges(followerId, followingId, options = {}) {
    if (!followerId || !followingId) return [];
    try {
      await this._ensureInitialized();
      const { collection, query, where, limit: firestoreLimit, getDocs } = await import('firebase/firestore');
      const snap = await getDocs(query(
        collection(this.firestore, 'follows'),
        where('followerId', '==', followerId),
        where('followingId', '==', followingId),
        firestoreLimit(20)
      ));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (err) {
      if (options.strict === true) throw err;
      logger.warn('Follow edge lookup failed; falling back to the deterministic id', {
        followerId,
        followingId,
        error: err?.message,
      });
      return [];
    }
  }

  async _findFollowEdge(followerId, followingId) {
    const edges = await this._findFollowEdges(followerId, followingId);
    return edges[0] || null;
  }

  async _hasFollowEdge(followerId, followingId) {
    return Boolean(await this._findFollowEdge(followerId, followingId));
  }

  async followUser(followerId, followingId) {
    if (followerId === followingId) throw new Error('Cannot follow yourself');
    await this._ensureInitialized();

    // Client-side UX guard against follow-storm abuse (server enforces real limits).
    const rl = rateLimiter.checkAndHit(`follow:${followerId}`, { max: 60, windowMs: 60000 });
    if (!rl.allowed) {
      throw errorHandler.enhance(new Error('Too many follows. Please slow down.'), { code: 5001, defaultMessage: 'Too many follows. Please slow down.' });
    }
    void socialGraphService.warmSessionSafetyGraph?.(followerId);

    // Offline-first: queue the op and resolve optimistically when the device is offline.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await this._assertNotBlocked(followerId, followingId);
      let cachedTargetIsPrivate = false;
      try {
        const memCached =
          this.cache?.get?.(`profile_${followingId}_${followerId}_normal`)?.data ||
          this.cache?.get?.(`profile_${followingId}`)?.data;
        if (memCached && typeof memCached.isPrivate === 'boolean') {
          cachedTargetIsPrivate = memCached.isPrivate;
        } else {
          const { readWarmProfile } = await import('../utils/localContentCache.js');
          const warm = readWarmProfile(followingId);
          if (warm && typeof warm.isPrivate === 'boolean') {
            cachedTargetIsPrivate = warm.isPrivate;
          }
        }
      } catch {
        cachedTargetIsPrivate = false;
      }
      await offlineQueue.enqueue({
        type: 'user.follow',
        payload: { followerId, followingId },
        ownerUid: followerId,
        idempotencyKey: `user.follow:follow:${followerId}:${followingId}`,
        priority: 'high',
      });
      this.cache.delete(`follow_${followerId}_${followingId}`);
      this.cache.delete(`follow_${followerId}_${followingId}_rev`);
      socialGraphService.applyFollowMutation(followerId, followingId, {
        isFollowing: !cachedTargetIsPrivate,
        requestStatus: cachedTargetIsPrivate ? 'pending' : null,
        deltaApplied: cachedTargetIsPrivate ? 0 : 1,
      });
      patchWarmConnectionsFollow(followerId, followingId, {
        isFollowing: !cachedTargetIsPrivate,
        requestStatus: cachedTargetIsPrivate ? 'pending' : null,
      });
      this._invalidateUserCache(followerId, {
        preserveSafety: true,
        preserveWarmConnections: true,
        preserveRelationshipPair: [followerId, followingId],
        skipFeedInvalidation: true,
        detail: { actorId: followerId, targetId: followingId, action: cachedTargetIsPrivate ? 'follow_requested' : 'follow' },
      });
      this._emitFollowChanged(followerId, followingId, cachedTargetIsPrivate ? 'requested' : 'following');
      auditLogger.log('social.follow.queued', { userId: followerId, meta: { followingId, targetIsPrivate: cachedTargetIsPrivate } });
      return cachedTargetIsPrivate
        ? { success: true, queued: true, requested: true, requestStatus: 'pending' }
        : { success: true, queued: true };
    }

    const { doc, getDoc, setDoc, deleteDoc, runTransaction, serverTimestamp } = await import('firebase/firestore');

    // A private account must approve a follow before it grants content access.
    // Run the block check and the target privacy lookup in parallel so Follow taps
    // complete in a single round-trip while still failing closed on either check.
    let targetIsPrivate = null;
    let usedCachedPrivacy = false;
    const cachedRaw = typeof socialGraphService?._readCache === 'function' && socialGraphService.rawProfileCache
      ? socialGraphService._readCache(socialGraphService.rawProfileCache, followingId, 60000)
      : null;
    if (cachedRaw && typeof cachedRaw.isPrivate === 'boolean') {
      targetIsPrivate = cachedRaw.isPrivate;
      usedCachedPrivacy = true;
    } else {
      const memProfile =
        this.cache?.get?.(`profile_${followingId}_${followerId}_normal`)?.data ||
        this.cache?.get?.(`profile_${followingId}`)?.data;
      if (memProfile && typeof memProfile.isPrivate === 'boolean') {
        targetIsPrivate = memProfile.isPrivate;
        usedCachedPrivacy = true;
      } else {
        try {
          const { readWarmProfile } = await import('../utils/localContentCache.js');
          const warm = readWarmProfile(followingId);
          if (warm && typeof warm.isPrivate === 'boolean') {
            targetIsPrivate = warm.isPrivate;
            usedCachedPrivacy = true;
          }
        } catch (error) { logIgnored('src/services/userService.js:1957')(error);
          // Warm cache unavailable; fall through to Firestore lookup
        }
      }
    }

    const countersReady = countersManager._ensure?.() ?? Promise.resolve();
    const existingEdgePromise = targetIsPrivate === true
      ? Promise.resolve(null)
      : this._findFollowEdge(followerId, followingId);

    if (targetIsPrivate === null) {
      const [, targetSnap] = await Promise.all([
        this._assertNotBlocked(followerId, followingId),
        getDoc(doc(this.firestore, 'users', followingId)).catch((privacyErr) => {
          logger.warn('Follow target privacy lookup failed; refusing the follow', { followingId, error: privacyErr?.message });
          throw privacyErr;
        }),
        countersReady,
      ]);
      targetIsPrivate = targetSnap.exists() && targetSnap.data()?.isPrivate === true;
    } else {
      await Promise.all([this._assertNotBlocked(followerId, followingId), countersReady]);
    }

    const submitPrivateFollowRequest = async () => {
      const [followSnap, existing, targetSnap] = await Promise.all([
        getDoc(doc(this.firestore, 'follows', `${followerId}_${followingId}`)).catch(() => null),
        getDoc(doc(this.firestore, 'follow_requests', `${followerId}_${followingId}`)).catch(() => null),
        getDoc(doc(this.firestore, 'users', followingId)).catch(() => null),
      ]);
      if (!targetSnap?.exists()) throw new Error('User not found');
      if (followSnap?.exists() || await this._hasFollowEdge(followerId, followingId)) {
        return { success: true, alreadyFollowing: true };
      }
      const requestRef = doc(this.firestore, 'follow_requests', `${followerId}_${followingId}`);
      const existingStatus = existing?.exists() ? existing.data()?.status : null;
      if (existingStatus === 'pending') {
        socialGraphService.applyFollowMutation(followerId, followingId, {
          isFollowing: false,
          requestStatus: 'pending',
          deltaApplied: 0,
        });
        patchWarmConnectionsFollow(followerId, followingId, {
          isFollowing: false,
          isMutualFriend: false,
          requestStatus: 'pending',
        });
        this._invalidateUserCache(followerId, {
          preserveSafety: true,
          preserveWarmConnections: true,
          preserveRelationshipPair: [followerId, followingId],
          skipFeedInvalidation: true,
          detail: { actorId: followerId, targetId: followingId, action: 'follow_requested' },
        });
        this._emitFollowChanged(followerId, followingId, 'requested');
        return { success: true, requested: true, requestStatus: 'pending', alreadyRequested: true };
      }
      if (existingStatus === 'blocked') {
        throw new Error('Cannot send a follow request to this user');
      }
      if (existing?.exists()) {
        // Recreate cleanly so the create rule (`status == 'pending'`) admits
        // re-requests after an earlier cancel or decline.
        await deleteDoc(requestRef).catch(() => null);
      }
      await setDoc(requestRef, {
        fromUserId: followerId,
        toUserId: followingId,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      void auditLogger.log('social.follow.requested', { userId: followerId, meta: { followingId } });
      socialGraphService.applyFollowMutation(followerId, followingId, {
        isFollowing: false,
        requestStatus: 'pending',
        deltaApplied: 0,
      });
      patchWarmConnectionsFollow(followerId, followingId, {
        isFollowing: false,
        isMutualFriend: false,
        requestStatus: 'pending',
      });
      this._invalidateUserCache(followerId, {
        preserveSafety: true,
        preserveWarmConnections: true,
        preserveRelationshipPair: [followerId, followingId],
        skipFeedInvalidation: true,
        detail: { actorId: followerId, targetId: followingId, action: 'follow_requested' },
      });
      this._invalidateUserCache(followingId, {
        preserveSafety: true,
        preserveRelationshipPair: [followerId, followingId],
        skipFeedInvalidation: true,
        detail: { actorId: followerId, targetId: followingId, action: 'follow_requested' },
      });
      this._emitFollowChanged(followerId, followingId, 'requested');
      this._notifyFollowRequestsChanged();
      // Dispatch notification asynchronously so the Follow button never waits on extra reads/writes.
      void (async () => {
        try {
          const [notifications, requester] = await Promise.all([
            this._getNotificationsService(),
            this.getUserProfile(followerId, followerId),
          ]);
          await notifications.sendNotification({
            type: 'follow_request',
            recipientId: followingId,
            senderId: followerId,
            title: 'New follow request',
            message: `${resolveActorName([requester?.displayName, requester?.username], followerId)} requested to follow you`,
            actionUrl: '/notifications?tab=network&networkTab=follow_requests',
            metadata: { fromUserId: followerId, requestId: `${followerId}_${followingId}`, requestNonce: Date.now() },
            priority: 'normal',
          });
        } catch (e) {
          logger.warn('Follow-request notification failed', { followerId, followingId, error: e?.message });
        }
      })();
      return { success: true, requested: true, requestStatus: 'pending' };
    };

    if (targetIsPrivate) {
      return submitPrivateFollowRequest();
    }

    const followRef = doc(this.firestore, 'follows', `${followerId}_${followingId}`);

    // Reuse the parallel legacy-edge lookup so we don't pay a second sequential round trip.
    const existingEdge = await existingEdgePromise;
    if (existingEdge) {
      if (existingEdge.id !== `${followerId}_${followingId}`) {
        try {
          await countersManager._ensure?.();
          const { doc: docRef, runTransaction: runTx } = await import('firebase/firestore');
          const canonicalRef = docRef(this.firestore, 'follows', `${followerId}_${followingId}`);
          const legacyRef = docRef(this.firestore, 'follows', existingEdge.id);
          await runTx(this.firestore, async (tx) => {
            const canonicalSnap = await tx.get(canonicalRef);
            const legacySnap = await tx.get(legacyRef);
            if (!legacySnap.exists()) return;
            if (!canonicalSnap.exists()) {
              tx.set(canonicalRef, {
                followerId,
                followingId,
                createdAt: legacySnap.data()?.createdAt || new Date(),
              });
            } else {
              // Both ids existed and both were counted; drop the duplicate.
              await countersManager.incrementInTransaction(tx, { docPath: `users/${followingId}`, field: 'followerCount', amount: -1 });
              await countersManager.incrementInTransaction(tx, { docPath: `users/${followerId}`, field: 'followingCount', amount: -1 });
            }
            tx.delete(legacyRef);
          });
        } catch (migrationErr) {
          logger.warn('Legacy follow edge migration failed', {
            followerId,
            followingId,
            edgeId: existingEdge.id,
            error: migrationErr?.message,
          });
        }
        countersManager.invalidate({ docPath: `users/${followingId}`, field: 'followerCount', preserveOptimistic: true });
        countersManager.invalidate({ docPath: `users/${followerId}`, field: 'followingCount', preserveOptimistic: true });
      }
      socialGraphService.applyFollowMutation(followerId, followingId, {
        isFollowing: true,
        requestStatus: null,
        deltaApplied: 0,
      });
      patchWarmConnectionsFollow(followerId, followingId, {
        isFollowing: true,
        requestStatus: null,
      });
      this._invalidateUserCache(followerId, {
        preserveSafety: true,
        preserveWarmConnections: true,
        preserveRelationshipPair: [followerId, followingId],
        skipFeedInvalidation: true,
        detail: { actorId: followerId, targetId: followingId, action: 'follow' },
      });
      this._emitFollowChanged(followerId, followingId, 'following');
      return { success: true, alreadyFollowing: true };
    }

    let result;
    try {
      await countersManager._ensure?.();
      result = await runTransaction(this.firestore, async (transaction) => {
        // The block gate ran in `_assertNotBlocked` via the spine's actor-scoped
        // read; a point read of an absent block edge here would be denied by the
        // `resource.data` rule and abort the follow (N033).
        const [snap, targetSnap] = await Promise.all([
          transaction.get(followRef),
          transaction.get(doc(this.firestore, 'users', followingId)),
        ]);
        if (!targetSnap.exists()) throw new Error('User not found');
        if (snap.exists()) return { success: true, alreadyFollowing: true };
        transaction.set(followRef, { followerId, followingId, createdAt: serverTimestamp() });
        // Sharded follower/following counters - no hot user-doc increments.
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${followingId}`, field: 'followerCount' });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${followerId}`, field: 'followingCount' });
        return { success: true, alreadyFollowing: false };
      });
    } catch (txErr) {
      const code = String(txErr?.code || '').toLowerCase();
      if (usedCachedPrivacy && (code.includes('permission') || String(txErr?.message || '').toLowerCase().includes('permission'))) {
        const freshTarget = await getDoc(doc(this.firestore, 'users', followingId)).catch(() => null);
        if (freshTarget?.exists() && freshTarget.data()?.isPrivate === true) {
          socialGraphService.rawProfileCache?.delete?.(followingId);
          return submitPrivateFollowRequest();
        }
      }
      throw txErr;
    }

    this.cache.delete(`follow_${followerId}_${followingId}`);
    if (result.success !== false && !result.alreadyFollowing && !result.requested) {
      countersManager.invalidate({ docPath: `users/${followingId}`, field: 'followerCount', preserveOptimistic: true, delta: 1 });
      countersManager.invalidate({ docPath: `users/${followerId}`, field: 'followingCount', preserveOptimistic: true, delta: 1 });
      void auditLogger.log('social.follow', { userId: followerId, meta: { followingId } });
      import('./userEventService.js')
        .then(({ getUserEventService }) => getUserEventService().record('follow', {
          userId: followerId,
          targetId: followingId,
          authorId: followingId,
        }))
        .catch((e) => logger.debug('Follow event write skipped', { followingId, error: e?.message }));
      import('./productAnalyticsService.js')
        .then(({ recordProductEvent }) => recordProductEvent('creator_followed', { targetId: followingId }))
        .catch((e) => logger.debug('Product follow event skipped', { followingId, error: e?.message }));
      this._recordFollowerSnapshotIfDue(followingId).catch((e) =>
        logger.warn('Follower snapshot failed', { followingId, error: e?.message }));
      // Non-blocking follow notification + XP award so the Follow button returns immediately.
      void (async () => {
        try {
          const notifications = await this._getNotificationsService();
          await notifications.createFollowNotification(followerId, followingId);
        } catch (e) {
          logger.warn('Follow notification failed', { followerId, followingId, error: e?.message });
        }
      })();
      void (async () => {
        try {
          const { levelSystemService } = await import('./levelSystemService.js');
          levelSystemService
            .awardExperience({ userId: followingId, action: 'follow_received', source: followerId })
            .catch((err) => logger.warn('follow_received XP award failed', { userId: followingId, error: err?.message }));
        } catch (e) {
          logger.warn('follow_received XP award failed', { userId: followingId, error: e?.message });
        }
      })();
    }
    socialGraphService.applyFollowMutation(followerId, followingId, {
      isFollowing: true,
      requestStatus: null,
      deltaApplied: result.alreadyFollowing ? 0 : 1,
    });
    const rawTargetForWarm = socialGraphService.rawProfileCache?.get?.(followingId)?.data || null;
    patchWarmConnectionsFollow(followerId, followingId, {
      isFollowing: true,
      requestStatus: null,
      targetProfile: rawTargetForWarm,
    });
    this._invalidateUserCache(followerId, {
      preserveSafety: true,
      preserveWarmConnections: true,
      preserveRelationshipPair: [followerId, followingId],
      detail: { actorId: followerId, targetId: followingId, action: 'follow' },
    });
    this._invalidateUserCache(followingId, {
      preserveSafety: true,
      preserveRelationshipPair: [followerId, followingId],
      skipFeedInvalidation: true,
      detail: { actorId: followerId, targetId: followingId, action: 'follow' },
    });
    this._emitFollowChanged(followerId, followingId, 'following');
    return result;
  }

  async unfollowUser(followerId, followingId) {
    if (followerId === followingId) throw new Error('Cannot unfollow yourself');
    await this._ensureInitialized();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await offlineQueue.enqueue({
        type: 'user.unfollow',
        payload: { followerId, followingId },
        ownerUid: followerId,
        idempotencyKey: `user.unfollow:follow:${followerId}:${followingId}`,
        priority: 'high',
      });
      this.cache.delete(`follow_${followerId}_${followingId}`);
      this.cache.delete(`follow_${followerId}_${followingId}_rev`);
      socialGraphService.applyFollowMutation(followerId, followingId, {
        isFollowing: false,
        requestStatus: null,
        deltaApplied: -1,
      });
      patchWarmConnectionsFollow(followerId, followingId, {
        isFollowing: false,
        isMutualFriend: false,
        requestStatus: null,
      });
      this._invalidateUserCache(followerId, {
        preserveSafety: true,
        preserveWarmConnections: true,
        preserveRelationshipPair: [followerId, followingId],
        skipFeedInvalidation: true,
        detail: { actorId: followerId, targetId: followingId, action: 'unfollow' },
      });
      this._emitFollowChanged(followerId, followingId, 'none');
      auditLogger.log('social.unfollow.queued', { userId: followerId, meta: { followingId } });
      return { success: true, queued: true };
    }
    const { doc, deleteDoc, runTransaction } = await import('firebase/firestore');
    const canonicalId = `${followerId}_${followingId}`;
    // Remove every edge for the pair, including legacy arbitrary-id duplicates
    // (each duplicate was counted once, so each delete decrements once).
    const countersReady = countersManager._ensure?.() ?? Promise.resolve();
    const discovered = await this._findFollowEdges(followerId, followingId);
    const edgeIds = new Set(discovered.map((edge) => edge.id));
    edgeIds.add(canonicalId);
    const edgeRefs = [...edgeIds].map((id) => doc(this.firestore, 'follows', id));
    await countersReady;
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snaps = [];
      for (const ref of edgeRefs) snaps.push(await transaction.get(ref));
      let removed = 0;
      snaps.forEach((snap, index) => {
        if (!snap.exists()) return;
        transaction.delete(edgeRefs[index]);
        removed += 1;
      });
      if (removed === 0) return { success: true, alreadyNotFollowing: true, removedEdges: 0 };
      // Sharded counter decrements - no hot user-doc writes.
      await countersManager.incrementInTransaction(transaction, { docPath: `users/${followingId}`, field: 'followerCount', amount: -removed });
      await countersManager.incrementInTransaction(transaction, { docPath: `users/${followerId}`, field: 'followingCount', amount: -removed });
      return { success: true, removedEdges: removed };
    });
    const removedEdges = result?.removedEdges || 0;
    // Best-effort non-blocking cleanup of any stale follow_requests edge so
    // subsequent re-follow requests against a private account start cleanly.
    void deleteDoc(doc(this.firestore, 'follow_requests', `${followerId}_${followingId}`)).catch((err) => {
      logger.debug('Stale follow request cleanup failed', { followerId, followingId, error: err?.message });
    });
    countersManager.invalidate({ docPath: `users/${followingId}`, field: 'followerCount', preserveOptimistic: true, delta: -removedEdges });
    countersManager.invalidate({ docPath: `users/${followerId}`, field: 'followingCount', preserveOptimistic: true, delta: -removedEdges });
    void auditLogger.log('social.unfollow', { userId: followerId, meta: { followingId, removedEdges } });
    this._recordFollowerSnapshotIfDue(followingId).catch((e) =>
      logger.warn('Follower snapshot failed', { followingId, error: e?.message }));
    socialGraphService.applyFollowMutation(followerId, followingId, {
      isFollowing: false,
      requestStatus: null,
      deltaApplied: -removedEdges,
    });
    patchWarmConnectionsFollow(followerId, followingId, {
      isFollowing: false,
      isMutualFriend: false,
      requestStatus: null,
    });
    this._invalidateUserCache(followerId, {
      preserveSafety: true,
      preserveWarmConnections: true,
      preserveRelationshipPair: [followerId, followingId],
      detail: { actorId: followerId, targetId: followingId, action: 'unfollow' },
    });
    this._invalidateUserCache(followingId, {
      preserveSafety: true,
      preserveRelationshipPair: [followerId, followingId],
      skipFeedInvalidation: true,
      detail: { actorId: followerId, targetId: followingId, action: 'unfollow' },
    });
    this._emitFollowChanged(followerId, followingId, 'none');
    return result;
  }

  // ---------- private-account follow requests ----------

  /**
   * Uids on either side of a block with `userId`, resolved through the spine's
   * actor-scoped list reads (a point read of an absent edge is denied by the
   * `resource.data` rules, so we never point-read a possibly-missing edge).
   * Used to keep blocked parties out of the request inboxes and the
   * search fallback.
   */
  async _blockedPairIds(userId) {
    if (!userId) return new Set();
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      return await getSocialGraphService().getBlockedPairIds(userId);
    } catch (err) {
      // If safety edges cannot be resolved, an actionable request inbox could
      // expose or approve a request across a block. Withhold the inbox instead.
      logger.warn('[UserService] blocked-pair read failed; withholding requests', { error: err?.message });
      throw err;
    }
  }

  /** Follow requests the user has received and not yet answered. */
  async getFollowRequests(userId, options = {}) {
    if (!userId) return { success: true, requests: [] };
    const hydrateProfiles = options?.hydrateProfiles !== false;
    const inflightKey = `follow_requests_${userId}_${hydrateProfiles ? 'full' : 'ids'}`;
    if (this.inFlightRequests.has(inflightKey)) {
      return this.inFlightRequests.get(inflightKey);
    }

    const reqPromise = (async () => {
      await this._ensureInitialized();
      const { collection, query, where, getDocs, limit: fLimit } = await import('firebase/firestore');
      const snap = await getDocs(query(
        collection(this.firestore, 'follow_requests'),
        where('toUserId', '==', userId),
        where('status', '==', 'pending'),
        fLimit(200)
      ));
      // A block is terminal: a pending request filed before the block must not
      // render an actionable "approve" affordance for the person it hides.
      const hidden = await this._blockedPairIds(userId);
      const rawRequests = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((r) => !hidden.has(r.fromUserId));

      if (!hydrateProfiles || rawRequests.length === 0) {
        return { success: true, requests: rawRequests };
      }

      const fromIds = [...new Set(rawRequests.map((r) => r.fromUserId).filter(Boolean))];
      let hydrated = new Map();
      if (fromIds.length > 0) {
        try {
          const hydratedList = await socialGraphService.hydrateProfiles(fromIds, { viewerId: userId, withPresence: false, withCounts: true });
          hydrated = new Map((Array.isArray(hydratedList) ? hydratedList : []).map((p) => [p?.uid || p?.id, p]));
        } catch (e) {
          logger.warn('Follow request profile hydration failed', { userId, error: e?.message });
        }
      }

      const requests = rawRequests.map((req) => {
        const peer = hydrated.get(req.fromUserId) || null;
        if (!peer) return req;
        const peerName = resolveActorName([peer.displayName, peer.username, req.fromUserDisplayName], req.fromUserId);
        return {
          ...req,
          fromUserDisplayName: peerName,
          fromUserUsername: peer.username || '',
          fromUserPhotoURL: peer.photoURL || req.fromUserPhotoURL || null,
          fromUserLevel: peer.level ?? null,
          peerProfile: peer,
        };
      });
      return { success: true, requests };
    })();

    this.inFlightRequests.set(inflightKey, reqPromise);
    try {
      return await reqPromise;
    } finally {
      if (this.inFlightRequests.get(inflightKey) === reqPromise) {
        this.inFlightRequests.delete(inflightKey);
      }
    }
  }

  /** Whether `followerId` has a pending follow request outstanding to `followingId`. */
  async getFollowRequestStatus(followerId, followingId) {
    if (!followerId || !followingId || followerId === followingId) return { status: null };
    try {
      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      const snap = await getDoc(doc(this.firestore, 'follow_requests', `${followerId}_${followingId}`));
      return { status: snap.exists() ? snap.data().status : null };
    } catch {
      return { status: null };
    }
  }

  /**
   * Owner approves a follow request: in one transaction, mark it accepted and
   * create the requester's follow edge (the consent path the `follows` create
   * rule recognises, since the edge's follower is not the caller).
   */
  async approveFollowRequest(requestId, ownerId) {
    await this._ensureInitialized();
    const { doc, getDoc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const requestRef = doc(this.firestore, 'follow_requests', requestId);
    // Resolve a legacy arbitrary-id edge before the transaction so approval
    // moves it to the canonical pair id instead of creating a second edge and
    // incrementing the follower counters twice.
    const preSnap = await getDoc(requestRef).catch(() => null);
    let legacyEdgeId = null;
    if (preSnap?.exists?.()) {
      const preReq = preSnap.data() || {};
      if (preReq.toUserId === ownerId && preReq.status === 'pending' && preReq.fromUserId) {
        const legacyEdge = await this._findFollowEdge(preReq.fromUserId, ownerId);
        if (legacyEdge && legacyEdge.id !== `${preReq.fromUserId}_${ownerId}`) {
          legacyEdgeId = legacyEdge.id;
        }
      }
    }
    let requesterId = null;
    await countersManager._ensure?.();
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(requestRef);
      if (!snap.exists()) throw new Error('Request not found');
      const req = snap.data();
      if (req.toUserId !== ownerId) throw new Error('Not authorized');
      if (req.status !== 'pending') throw new Error('Already processed');
      requesterId = req.fromUserId;

      // A block is terminal: approving across a block would create the very
      // follow edge the block removed (and grant a blocked party content
      // access). Refuse and close the request instead.
      if (await this._isBlockedPair(ownerId, req.fromUserId)) {
        transaction.update(requestRef, { status: 'blocked', updatedAt: serverTimestamp() });
        return { success: false, blocked: true };
      }

      const followRef = doc(this.firestore, 'follows', `${req.fromUserId}_${req.toUserId}`);
      const legacyRef = legacyEdgeId ? doc(this.firestore, 'follows', legacyEdgeId) : null;
      const followSnap = await transaction.get(followRef);
      const legacySnap = legacyRef ? await transaction.get(legacyRef) : null;

      transaction.update(requestRef, { status: 'accepted', updatedAt: serverTimestamp() });
      let counterDelta = 0;
      if (!followSnap.exists()) {
        transaction.set(
          followRef,
          { followerId: req.fromUserId, followingId: req.toUserId, createdAt: serverTimestamp() }
        );
        if (legacySnap?.exists()) {
          // The edge already existed at a legacy id; moving it is not a new follow.
          transaction.delete(legacyRef);
        } else {
          counterDelta = 1;
          await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.toUserId}`, field: 'followerCount' });
          await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.fromUserId}`, field: 'followingCount' });
        }
      } else if (legacySnap?.exists()) {
        // Both ids exist: keep the canonical edge and remove the duplicate.
        transaction.delete(legacyRef);
        counterDelta = -1;
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.toUserId}`, field: 'followerCount', amount: -1 });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.fromUserId}`, field: 'followingCount', amount: -1 });
      }
      return { success: true, counterDelta };
    });

    // A blocked approval is a no-op write (status -> 'blocked'); skip the
    // counters/notification/XP side effects that only make sense for a real
    // accepted edge.
    if (!result.success) {
      this._invalidateUserCache(ownerId, { preserveSafety: true });
      return result;
    }

    const approvedDelta = result.counterDelta ?? 0;
    countersManager.invalidate({ docPath: `users/${ownerId}`, field: 'followerCount', delta: approvedDelta });
    countersManager.invalidate({ docPath: `users/${requesterId}`, field: 'followingCount', delta: approvedDelta });
    if (requesterId) {
      auditLogger.log('social.follow.approved', { userId: ownerId, meta: { requesterId } });
      try {
        const notif = await this._getNotificationsService();
        const owner = await this.getUserProfile(ownerId, ownerId);
        await notif.sendNotification({
          type: 'follow_accepted',
          recipientId: requesterId,
          senderId: ownerId,
          title: 'Follow request accepted',
          message: `${resolveActorName([owner?.displayName, owner?.username], ownerId)} accepted your follow request`,
          actionUrl: `/profile/${ownerId}`,
          metadata: { userId: ownerId },
        });
      } catch (e) {
        logger.warn('Follow-accept notification failed', { requesterId, ownerId, error: e?.message });
      }
      // The edge now exists; credit the owner's follow_received XP (verified
      // server-side against the edge, so it is idempotent per follower).
      try {
        const { levelSystemService } = await import('./levelSystemService.js');
        levelSystemService
          .awardExperience({ userId: ownerId, action: 'follow_received', source: requesterId })
          .catch((err) => logger.warn('follow-accept XP award failed', { userId: ownerId, error: err?.message }));
      } catch (e) {
        logger.warn('follow-accept XP award failed', { userId: ownerId, error: e?.message });
      }
      if (requesterId) {
        socialGraphService.applyFollowMutation(requesterId, ownerId, {
          isFollowing: true,
          requestStatus: null,
          deltaApplied: approvedDelta,
        });
      }
      if (requesterId) {
        this._invalidateUserCache(requesterId, {
          preserveSafety: true,
          detail: { actorId: ownerId, targetId: requesterId, action: 'follow_approved' },
        });
      }
    }
    this._invalidateUserCache(ownerId, {
      preserveSafety: true,
      detail: { actorId: ownerId, targetId: requesterId, action: 'follow_approved' },
    });
    this._notifyFollowRequestsChanged();
    return result;
  }

  /** Owner declines a follow request (status only; no edge is created). */
  async declineFollowRequest(requestId, ownerId) {
    await this._ensureInitialized();
    const { doc, getDoc, updateDoc, serverTimestamp } = await import('firebase/firestore');
    const requestRef = doc(this.firestore, 'follow_requests', requestId);
    const snap = await getDoc(requestRef);
    if (!snap.exists()) throw new Error('Request not found');
    if (snap.data().toUserId !== ownerId) throw new Error('Not authorized');
    if (snap.data().status !== 'pending') throw new Error('Already processed');
    const fromUid = snap.data().fromUserId;
    await updateDoc(requestRef, { status: 'declined', updatedAt: serverTimestamp() });
    if (fromUid) {
      socialGraphService.applyFollowMutation(fromUid, ownerId, { isFollowing: false, requestStatus: null, deltaApplied: 0 });
      this._invalidateUserCache(fromUid, { preserveSafety: true, skipFeedInvalidation: true });
    }
    this._invalidateUserCache(ownerId, { preserveSafety: true, skipFeedInvalidation: true });
    this._notifyFollowRequestsChanged();
    return { success: true };
  }

  /**
   * Requester withdraws their own pending follow request. Without this the
   * request could only be answered by the target, so the requester's button
   * stayed stuck on "Requested" forever (a dead end). The request id is
   * deterministic (`${fromUserId}_${toUserId}`), and the rule permits the
   * `fromUserId` party to update/delete, so no list read is needed.
   */
  async cancelFollowRequest(fromUserId, toUserId) {
    if (!fromUserId || !toUserId || fromUserId === toUserId) return { success: false };
    await this._ensureInitialized();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      await offlineQueue.enqueue({
        type: 'user.cancelFollowRequest',
        payload: { followerId: fromUserId, followingId: toUserId },
        ownerUid: fromUserId,
        idempotencyKey: `user.cancelFollowRequest:follow:${fromUserId}:${toUserId}`,
        priority: 'high',
      });
      socialGraphService.applyFollowMutation(fromUserId, toUserId, {
        isFollowing: false,
        requestStatus: null,
        deltaApplied: 0,
      });
      patchWarmConnectionsFollow(fromUserId, toUserId, {
        isFollowing: false,
        isMutualFriend: false,
        requestStatus: null,
      });
      this._invalidateUserCache(fromUserId, {
        preserveSafety: true,
        preserveWarmConnections: true,
        preserveRelationshipPair: [fromUserId, toUserId],
        skipFeedInvalidation: true,
        detail: { actorId: fromUserId, targetId: toUserId, action: 'follow_cancelled' },
      });
      this._emitFollowChanged(fromUserId, toUserId, 'none');
      this._notifyFollowRequestsChanged();
      return { success: true, queued: true };
    }
    const { doc, getDoc, updateDoc, serverTimestamp } = await import('firebase/firestore');
    const requestRef = doc(this.firestore, 'follow_requests', `${fromUserId}_${toUserId}`);
    try {
      const snap = await getDoc(requestRef);
      if (snap.exists() && snap.data()?.fromUserId === fromUserId && snap.data()?.status === 'pending') {
        await updateDoc(requestRef, { status: 'cancelled', updatedAt: serverTimestamp() });
      }
    } catch (err) {
      // An absent request is denied by the resource.data rule; treat it as
      // already-cancelled rather than surfacing an error to the user.
      logger.debug('[UserService] cancelFollowRequest no-op', { fromUserId, toUserId, error: err?.message });
    }
    socialGraphService.applyFollowMutation(fromUserId, toUserId, {
      isFollowing: false,
      requestStatus: null,
      deltaApplied: 0,
    });
    patchWarmConnectionsFollow(fromUserId, toUserId, {
      isFollowing: false,
      isMutualFriend: false,
      requestStatus: null,
    });
    this._invalidateUserCache(fromUserId, {
      preserveSafety: true,
      preserveWarmConnections: true,
      preserveRelationshipPair: [fromUserId, toUserId],
      skipFeedInvalidation: true,
      detail: { actorId: fromUserId, targetId: toUserId, action: 'follow_cancelled' },
    });
    this._invalidateUserCache(toUserId, {
      preserveSafety: true,
      preserveRelationshipPair: [fromUserId, toUserId],
      skipFeedInvalidation: true,
      detail: { actorId: fromUserId, targetId: toUserId, action: 'follow_cancelled' },
    });
    this._emitFollowChanged(fromUserId, toUserId, 'none');
    this._notifyFollowRequestsChanged();
    return { success: true };
  }

  async getFollowStatus(followerId, followingId, options = {}) {
    if (!followerId || !followingId || followerId === followingId) return { isFollowing: false };
    // `includeReverse` adds the follow-back edge, which is what makes a
    // relationship mutual. Per-card callers (PostCard) only need the forward
    // flag, so the extra point read stays opt-in rather than doubling every
    // feed card's read cost.
    const includeReverse = options.includeReverse === true;
    const cacheKey = `follow_${followerId}_${followingId}${includeReverse ? '_rev' : ''}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data;
    }
    if (typeof socialGraphService?._readCache === 'function') {
      const edgeHit = socialGraphService.edgeCache
        ? socialGraphService._readCache(socialGraphService.edgeCache, `edge_${followerId}_${followingId}`, 60000)
        : null;
      const followHit = edgeHit || (!includeReverse && socialGraphService.followEdgeCache
        ? socialGraphService._readCache(socialGraphService.followEdgeCache, `follow_${followerId}_${followingId}_req`, 60000)
        : null);
      if (followHit) {
        const fastResult = { isFollowing: Boolean(followHit.isFollowing) };
        if (includeReverse) {
          fastResult.isFollower = Boolean(followHit.isFollower);
          fastResult.isMutualFriend = Boolean(followHit.isFollowing && followHit.isFollower);
        }
        if (!fastResult.isFollowing && followHit.requestStatus === 'pending') {
          fastResult.requestStatus = 'pending';
        }
        this.cache.set(cacheKey, { data: fastResult, timestamp: Date.now() });
        return fastResult;
      }
    }
    const inflight = this.inFlightRequests.get(cacheKey);
    if (inflight) return inflight;

    const req = (async () => {
      try {
        await this._ensureInitialized();
        const { doc, getDoc } = await import('firebase/firestore');
        const [snap, reverseSnap] = await Promise.all([
          getDoc(doc(this.firestore, 'follows', `${followerId}_${followingId}`)),
          includeReverse
            ? getDoc(doc(this.firestore, 'follows', `${followingId}_${followerId}`))
            : Promise.resolve(null),
        ]);
        let forwardExists = snap.exists();
        let reverseExists = Boolean(reverseSnap?.exists());
        // A legacy edge at an arbitrary id is still a real edge. Resolve the
        // pair before reporting "not following" (this also stops a repeat
        // follow from being offered for an account already followed).
        if (!forwardExists) forwardExists = await this._hasFollowEdge(followerId, followingId);
        if (includeReverse && !reverseExists) reverseExists = await this._hasFollowEdge(followingId, followerId);
        let result = { isFollowing: forwardExists };
        if (includeReverse) {
          result.isFollower = reverseExists;
          result.isMutualFriend = result.isFollowing && result.isFollower;
        }
        // No edge yet: a private target may still have an unanswered request. The
        // UI must show "Requested" rather than "Follow" so a tap does not look
        // like a no-op (the second tap returns alreadyRequested). The read rule is
        // `resource.data`-based, so a get() of an absent request is denied — that
        // is the common case, hence the isolated catch.
        if (!result.isFollowing) {
          try {
            const reqSnap = await getDoc(doc(this.firestore, 'follow_requests', `${followerId}_${followingId}`));
            if (reqSnap.exists() && reqSnap.data()?.status === 'pending') {
              // Keep the reverse edge: a private target can follow the viewer
              // while the viewer's request is still pending, and replacing the
              // object dropped isFollower.
              result.requestStatus = 'pending';
            }
          } catch (error) { logIgnored('src/services/userService.js:2725')(error); /* no request edge for this pair */ }
        }
        this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
        return result;
      } catch (error) {
        logger.warn('[UserService] Follow status unavailable', { error: error?.message });
        return { isFollowing: false, isFollower: false, isMutualFriend: false, unavailable: true };
      } finally {
        if (this.inFlightRequests.get(cacheKey) === req) {
          this.inFlightRequests.delete(cacheKey);
        }
      }
    })();

    this.inFlightRequests.set(cacheKey, req);
    return req;
  }

  async checkFollowStatus(followerId, followingId) {
    return this.getFollowStatus(followerId, followingId);
  }

  /**
   * Batch relationship lookup: for the viewer, returns follow state toward each
   * target in one query. This is the single source of truth used by list UIs.
   * @param {string} viewerId - Acting user ID
   * @param {string[]} targetIds - Target user IDs
   * @returns {Promise<Map<string, {isFollowing: boolean, isFollower: boolean, isMutualFriend: boolean}>>}
   */
  async getFollowStates(viewerId, targetIds = []) {
    const states = new Map();
    const targets = [...new Set((targetIds || []).filter(Boolean))];

    if (!viewerId || targets.length === 0) return states;

    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edgeMap = await getSocialGraphService().getEdgeSet(viewerId, targets, { include: ['follow'] });
      for (const id of targets) {
        const edge = edgeMap.get(id) || {};
        states.set(id, {
          isFollowing: Boolean(edge.isFollowing),
          isFollower: Boolean(edge.isFollower),
          isMutualFriend: Boolean(edge.isMutualFriend),
          requestStatus: edge.requestStatus ?? null,
        });
      }
    } catch (err) {
      logger.warn('[UserService] getFollowStates failed', { viewerId, error: err?.message });
      for (const id of targets) {
        states.set(id, { isFollowing: false, isFollower: false, isMutualFriend: false, requestStatus: null });
      }
    }

    return states;
  }

  /**
   * Evaluates comprehensive relationship state between two users
   * @param {string} userA - Acting user ID
   * @param {string} userB - Target user ID
   * @returns {Promise<{ isOwner: boolean, isFollowing: boolean, isFollower: boolean, isMutualFriend: boolean, isBlocking: boolean, isBlockedBy: boolean, isBlocked: boolean, canMessage: boolean, canViewPrivate: boolean }>}
   */
  async getRelationshipState(userA, userB) {
    if (!userA || !userB) {
      return {
        isOwner: false,
        isFollowing: false,
        isFollower: false,
        isMutualFriend: false,
        isBlocking: false,
        isBlockedBy: false,
        isBlocked: false,
        canMessage: false,
        canViewPrivate: false
      };
    }
    if (userA === userB) {
      return {
        isOwner: true,
        isFollowing: false,
        isFollower: false,
        isMutualFriend: false,
        isBlocking: false,
        isBlockedBy: false,
        isBlocked: false,
        canMessage: true,
        canViewPrivate: true
      };
    }

    // Single graph read; the spine owns follow/block/mute/restrict resolution.
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(userA, userB);
      return {
        isOwner: false,
        isFollowing: edge.isFollowing,
        isFollower: edge.isFollower,
        isMutualFriend: edge.isMutualFriend,
        isBlocking: edge.isBlocking,
        isBlockedBy: edge.isBlockedBy,
        isBlocked: edge.isBlocked,
        isMuted: edge.isMuted,
        isRestricted: edge.isRestricted,
        requestStatus: edge.requestStatus ?? null,
        canMessage: !edge.isBlocked && !edge.isRestricted,
        canViewPrivate: !edge.isBlocked && (edge.isMutualFriend || edge.isFollowing)
      };
    } catch (err) {
      // A failed safety-graph read is not an empty relationship. Returning an
      // all-false edge turns a rules denial or network failure into permission
      // to render the profile, which is an authorization bypass. Callers must
      // render an explicit unresolved state instead.
      logger.warn('[UserService] getRelationshipState failed', { userA, userB, error: err?.message });
      const unresolved = new Error('Relationship state could not be verified.');
      unresolved.code = 'relationship/unresolved';
      unresolved.cause = err;
      throw unresolved;
    }
  }

  /**
   * First-paint relationship seed for UI chrome. Never an access decision;
   * `getRelationshipState` performs the authoritative graph read.
   */
  peekRelationshipState(userA, userB) {
    if (!userA || !userB) return null;
    if (userA === userB) {
      return {
        isOwner: true, isFollowing: false, isFollower: false, isMutualFriend: false,
        isBlocking: false, isBlockedBy: false, isBlocked: false, isMuted: false,
        isRestricted: false, requestStatus: null, canMessage: true, canViewPrivate: true,
      };
    }
    const edge = socialGraphService.peekRelationship?.(userA, userB);
    if (!edge) return null;
    return {
      isOwner: false,
      isFollowing: edge.isFollowing,
      isFollower: edge.isFollower,
      isMutualFriend: edge.isMutualFriend,
      isBlocking: edge.isBlocking,
      isBlockedBy: edge.isBlockedBy,
      isBlocked: edge.isBlocked,
      isMuted: edge.isMuted,
      isRestricted: edge.isRestricted,
      requestStatus: edge.requestStatus ?? null,
      canMessage: !edge.isBlocked && !edge.isRestricted,
      canViewPrivate: !edge.isBlocked && (edge.isMutualFriend || edge.isFollowing),
    };
  }

  /**
   * Gate a social *list* on the target's resolved list scope. `follows` is
   * list-readable to signed-in clients (feed/count support), so hiding a list
   * in the UI is not an access control: every service read must resolve the
   * owner's followers/following/friends scope and fail closed.
   */
  async _connectionListGate(targetUid, viewerId, capabilityKey) {
    if (!targetUid) return { allowed: false };
    const viewer = viewerId || this.auth?.currentUser?.uid || null;
    if (viewer && viewer === targetUid) return { allowed: true };
    if (!viewer) return { allowed: false };
    const profile = await this.getUserProfile(targetUid, viewer).catch(() => null);
    if (!profile || profile.isBlocked) return { allowed: false };
    return { allowed: profile[capabilityKey] === true };
  }

  async getFriends(userId, options = {}) {
    // A friend is a MUTUAL follow (matching ConnectionsScreen/FriendsScreen),
    // not merely someone the user follows. The spine pages the following edges,
    // keeps follow-backs, and hydrates them in one batch.
    const targetUid = options?.targetUid || userId;
    const viewerId = options.viewerId || this.auth?.currentUser?.uid || null;
    const gate = await this._connectionListGate(targetUid, viewerId, 'canViewFriendsList');
    if (!gate.allowed) {
      return { success: false, permissionDenied: true, friends: [], hasMore: false, nextCursor: null, total: 0 };
    }
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listMutualConnections(targetUid, {
      viewerId,
      limit: options.limit || USER_CONFIG.FRIENDS_PAGE_SIZE,
      cursor: options.startAfter || null,
    });
    return {
      success: res.success !== false,
      ...(res.permissionDenied ? { permissionDenied: true } : {}),
      friends: res.connections,
      hasMore: res.hasMore,
      nextCursor: res.nextCursor,
      total: res.count,
    };
  }

  /**
   * Get followers list for a user (bounded, index-backed, batched hydration).
   * @param {string} userId - User ID
   * @param {Object} options - Query options { limit, startAfter, viewerId }
   * @returns {Object} { success, followers, hasMore, nextCursor, total }
   */
  async getFollowers(userId, options = {}) {
    const targetUid = options?.targetUid || userId;
    const viewerId = options.viewerId || this.auth?.currentUser?.uid || null;
    const gate = await this._connectionListGate(targetUid, viewerId, 'canViewFollowersList');
    if (!gate.allowed) {
      return { success: false, permissionDenied: true, followers: [], hasMore: false, nextCursor: null, total: 0 };
    }
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listConnections(targetUid, 'followers', {
      viewerId,
      limit: options.limit || USER_CONFIG.FRIENDS_PAGE_SIZE,
      cursor: options.startAfter || null,
    });
    return {
      success: res.success !== false,
      ...(res.permissionDenied ? { permissionDenied: true } : {}),
      followers: res.connections,
      hasMore: res.hasMore,
      nextCursor: res.nextCursor,
      total: res.count,
    };
  }

  /**
   * Get following list for a user (bounded, index-backed, batched hydration).
   * @param {string} userId - User ID
   * @param {Object} options - Query options { limit, startAfter, viewerId }
   * @returns {Object} { success, following, hasMore, nextCursor, total }
   */
  async getFollowing(userId, options = {}) {
    const targetUid = options?.targetUid || userId;
    const viewerId = options.viewerId || this.auth?.currentUser?.uid || null;
    const gate = await this._connectionListGate(targetUid, viewerId, 'canViewFollowingList');
    if (!gate.allowed) {
      return { success: false, permissionDenied: true, following: [], hasMore: false, nextCursor: null, total: 0 };
    }
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listConnections(targetUid, 'following', {
      viewerId,
      limit: options.limit || USER_CONFIG.FRIENDS_PAGE_SIZE,
      cursor: options.startAfter || null,
    });
    return {
      success: res.success !== false,
      ...(res.permissionDenied ? { permissionDenied: true } : {}),
      following: res.connections,
      hasMore: res.hasMore,
      nextCursor: res.nextCursor,
      total: res.count,
    };
  }

  async getMutualFriends(userId, otherUserId) {
    const gate = await this._connectionListGate(otherUserId, userId, 'canViewFriendsList');
    if (!gate.allowed) {
      return { success: false, permissionDenied: true, mutualFriends: [], totalCount: 0, truncated: false };
    }
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const result = await getSocialGraphService().getMutualConnectionsDetailed(userId, otherUserId);
    return {
      success: true,
      mutualFriends: result.mutualFriends,
      totalCount: result.totalCount,
      truncated: result.truncated,
    };
  }

  async getFriendRecommendations(userId, limit = USER_CONFIG.DEFAULT_RECOMMENDATIONS_LIMIT) {
    const now = Date.now();
    const size = Math.max(1, Math.min(Number(limit) || USER_CONFIG.DEFAULT_RECOMMENDATIONS_LIMIT, 100));
    // The limit is part of the key: caching a 6-item page under the bare uid
    // served 6 rows to a later 20-row caller (and vice versa).
    const recommendationCacheKey = `${userId}_${size}`;
    const cached = this.recommendationCache.get(recommendationCacheKey);
    if (cached && (now - cached.timestamp) < USER_CONFIG.RECOMMENDATION_CACHE_MS) {
      return { success: true, recommendations: cached.recommendations };
    }

    let recommendations = [];
    let succeeded = false;
    try {
      const { getSocialGraphService } = await import('./socialGraphService.js');
      recommendations = await getSocialGraphService().getSuggestions(userId, { limit: size });
      succeeded = true;
    } catch (err) {
      logger.warn('[UserService] recommendations failed', { userId, error: err?.message });
    }
    if (succeeded) {
      this.recommendationCache.set(recommendationCacheKey, { timestamp: now, recommendations });
      return { success: true, recommendations };
    }
    // Never cache a failed read as an empty suggestion set.
    return {
      success: false,
      recommendations: cached?.recommendations || [],
      ...(cached ? { stale: true } : {}),
    };
  }

  async getSuggestions(userId, limitOrOptions = USER_CONFIG.DEFAULT_RECOMMENDATIONS_LIMIT) {
    const resolvedLimit = typeof limitOrOptions === 'object' && limitOrOptions !== null
      ? (limitOrOptions.limit ?? USER_CONFIG.DEFAULT_RECOMMENDATIONS_LIMIT)
      : limitOrOptions;
    const res = await this.getFriendRecommendations(userId, resolvedLimit);
    const list = Array.isArray(res?.recommendations) ? res.recommendations : [];
    return {
      success: res?.success !== false,
      suggestions: list,
      recommendations: list,
      ...(res?.stale ? { stale: true } : {}),
    };
  }

  async sendFriendRequest(fromUserId, toUserId) {
    if (fromUserId === toUserId) throw new Error('Cannot send to yourself');
    await this._ensureInitialized();
    await this._assertNotBlocked(fromUserId, toUserId);

    // Already friends (mutual follows)? No request needed.
    if (await this.areFriends(fromUserId, toUserId)) {
      return { success: true, alreadyFriends: true };
    }

    // Rate-limit friend requests (spam prevention UX guard).
    const rl = rateLimiter.checkAndHit(`friend_request:${fromUserId}`, { max: 30, windowMs: 60000 });
    if (!rl.allowed) {
      throw errorHandler.enhance(new Error('Too many friend requests. Please slow down.'), { code: 5001, defaultMessage: 'Too many friend requests. Please slow down.' });
    }

    const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const requestId = `${fromUserId}_${toUserId}`;
    const requestRef = doc(this.firestore, 'friend_requests', requestId);
    const fromUser = await this.getUserProfile(fromUserId, fromUserId);
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(requestRef);
      if (snap.exists() && snap.data().status === 'pending') {
        return { success: true, alreadyRequested: true, requestId };
      }
      const requestData = {
        fromUserDisplayName: resolveActorName([fromUser?.displayName, fromUser?.username], fromUserId),
        fromUserPhotoURL: fromUser?.photoURL || null,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (snap.exists()) {
        // A declined/cancelled request can be sent again. Update only mutable
        // request fields so immutable sender/recipient identity and any
        // compatible historical metadata remain intact under Firestore rules.
        const previousStatus = snap.data().status;
        // An accepted request is historical once the friendship is removed;
        // allow the sender to open it again as a fresh pending request.
        if (!['declined', 'cancelled', 'accepted'].includes(previousStatus)) {
          throw new Error('This friend request can no longer be re-sent.');
        }
        transaction.update(requestRef, requestData);
      } else {
        transaction.set(requestRef, { fromUserId, toUserId, ...requestData });
      }
      return { success: true, alreadyRequested: false, requestId };
    });

    // Notify the recipient (best-effort, never breaks the request).
    if (!result.alreadyRequested) {
      try {
        const { getNotificationsService } = await import('./notificationsService.js');
        await getNotificationsService().createFriendRequestNotification(
          fromUserId,
          toUserId,
          resolveActorName([fromUser?.displayName, fromUser?.username], fromUserId)
        );
      } catch (e) {
        logger.warn('Friend-request notification failed', { fromUserId, toUserId, error: e?.message });
      }
      this._notifyFriendRequestsChanged();
    }
    return result;
  }

  /**
   * Cancels a pending friend request (sender-side).
   * @param {string} fromUserId - the sender
   * @param {string} toUserId - the recipient
   */
  async cancelFriendRequest(fromUserId, toUserId) {
    await this._ensureInitialized();
    const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'friend_requests', `${fromUserId}_${toUserId}`);
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) return { success: true, notFound: true };
      if (snap.data().fromUserId !== fromUserId) throw new Error('Not authorized');
      if (snap.data().status !== 'pending') return { success: true, notPending: true };
      transaction.update(ref, { status: 'cancelled', updatedAt: serverTimestamp() });
      return { success: true };
    });
    this._notifyFriendRequestsChanged();
    return result;
  }

  /**
   * Pure decision for accepting a friend request. Kept separate from the
   * transaction so the edge/counter combinatorics can be unit-tested.
   *
   * `createForward` / `createReverse` report whether the canonical edge must be
   * materialised. `forwardDelta` / `reverseDelta` report the net counter change:
   *   - missing canonical + no legacy duplicate  -> +1 (new edge)
   *   - missing canonical + legacy duplicate      ->  0 (fold legacy, no double count)
   *   - existing canonical + legacy duplicate      -> -1 (drop the duplicate)
   *   - existing canonical + no legacy duplicate   ->  0 (nothing to do)
   */
  _resolveFriendAcceptancePlan({ forwardExists, reverseExists, legacyForwardExists, legacyReverseExists }) {
    const createForward = !forwardExists;
    const createReverse = !reverseExists;
    const forwardDelta = createForward ? (legacyForwardExists ? 0 : 1) : (legacyForwardExists ? -1 : 0);
    const reverseDelta = createReverse ? (legacyReverseExists ? 0 : 1) : (legacyReverseExists ? -1 : 0);
    return {
      createForward,
      createReverse,
      forwardDelta,
      reverseDelta,
      deleteLegacyForward: Boolean(legacyForwardExists),
      deleteLegacyReverse: Boolean(legacyReverseExists),
    };
  }

  async acceptFriendRequest(requestId, userId) {
    await this._ensureInitialized();
    const { doc, getDoc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const requestRef = doc(this.firestore, 'friend_requests', requestId);
    // Resolve legacy arbitrary-id edges before the transaction so retries never
    // re-run collection queries inside runTransaction and duplicates are safely
    // canonicalized without double-counting followers.
    const preSnap = await getDoc(requestRef).catch(() => null);
    let legacyForwardId = null;
    let legacyReverseId = null;
    if (preSnap?.exists?.()) {
      const preReq = preSnap.data() || {};
      if (preReq.toUserId === userId && preReq.status === 'pending' && preReq.fromUserId) {
        const [legacyForward, legacyReverse] = await Promise.all([
          this._findFollowEdge(preReq.fromUserId, preReq.toUserId),
          this._findFollowEdge(preReq.toUserId, preReq.fromUserId),
        ]);
        if (legacyForward && legacyForward.id !== `${preReq.fromUserId}_${preReq.toUserId}`) {
          legacyForwardId = legacyForward.id;
        }
        if (legacyReverse && legacyReverse.id !== `${preReq.toUserId}_${preReq.fromUserId}`) {
          legacyReverseId = legacyReverse.id;
        }
      }
    }
    let requesterId = null;
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(requestRef);
      if (!snap.exists()) throw new Error('Request not found');
      const req = snap.data();
      if (req.toUserId !== userId) throw new Error('Not authorized');
      if (req.status !== 'pending') throw new Error('Already processed');
      requesterId = req.fromUserId;

      // A block is terminal: accepting would mint the mutual follow edges the
      // block removed. Refuse and close the request instead.
      if (await this._isBlockedPair(userId, req.fromUserId)) {
        transaction.update(requestRef, { status: 'blocked', updatedAt: serverTimestamp() });
        return { success: false, blocked: true };
      }

      // Read both directions before the first transaction write. A creator
      // follow may already exist when the reciprocal friend request is
      // accepted; only create missing edges and increment only their counters.
      const f1 = doc(this.firestore, 'follows', `${req.fromUserId}_${req.toUserId}`);
      const f2 = doc(this.firestore, 'follows', `${req.toUserId}_${req.fromUserId}`);
      const lfRef = legacyForwardId ? doc(this.firestore, 'follows', legacyForwardId) : null;
      const lrRef = legacyReverseId ? doc(this.firestore, 'follows', legacyReverseId) : null;
      const [f1Snap, f2Snap, lfSnap, lrSnap] = await Promise.all([
        transaction.get(f1),
        transaction.get(f2),
        lfRef ? transaction.get(lfRef) : Promise.resolve(null),
        lrRef ? transaction.get(lrRef) : Promise.resolve(null),
      ]);
      const {
        createForward,
        createReverse,
        forwardDelta,
        reverseDelta,
        deleteLegacyForward,
        deleteLegacyReverse,
      } = this._resolveFriendAcceptancePlan({
        forwardExists: f1Snap.exists(),
        reverseExists: f2Snap.exists(),
        legacyForwardExists: Boolean(lfSnap?.exists?.()),
        legacyReverseExists: Boolean(lrSnap?.exists?.()),
      });

      transaction.update(requestRef, { status: 'accepted', updatedAt: serverTimestamp() });

      if (createForward) {
        transaction.set(f1, { followerId: req.fromUserId, followingId: req.toUserId, createdAt: serverTimestamp() });
      }
      if (deleteLegacyForward && lfRef) {
        transaction.delete(lfRef);
      }
      if (forwardDelta !== 0) {
        const forwardAmount = forwardDelta < 0 ? { amount: -1 } : {};
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.toUserId}`, field: 'followerCount', ...forwardAmount });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.fromUserId}`, field: 'followingCount', ...forwardAmount });
      }

      if (createReverse) {
        transaction.set(f2, { followerId: req.toUserId, followingId: req.fromUserId, createdAt: serverTimestamp() });
      }
      if (deleteLegacyReverse && lrRef) {
        transaction.delete(lrRef);
      }
      if (reverseDelta !== 0) {
        const reverseAmount = reverseDelta < 0 ? { amount: -1 } : {};
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.fromUserId}`, field: 'followerCount', ...reverseAmount });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${req.toUserId}`, field: 'followingCount', ...reverseAmount });
      }

      return {
        success: true,
        createdForward: createForward,
        createdReverse: createReverse,
        deltaForward: forwardDelta,
        deltaReverse: reverseDelta,
      };
    });

    if (requesterId && result.success) {
      countersManager.invalidate({ docPath: `users/${requesterId}`, field: 'followingCount' });
      countersManager.invalidate({ docPath: `users/${requesterId}`, field: 'followerCount' });
      countersManager.invalidate({ docPath: `users/${userId}`, field: 'followingCount' });
      countersManager.invalidate({ docPath: `users/${userId}`, field: 'followerCount' });
      try {
        const notif = await this._getNotificationsService();
        const accepter = await this.getUserProfile(userId, userId);
        await notif.sendNotification({
          type: 'friend_accepted', recipientId: requesterId, senderId: userId,
          title: 'Friend request accepted',
          message: `${resolveActorName([accepter?.displayName, accepter?.username], userId)} accepted your request`,
          actionUrl: `/profile/${userId}`,
          metadata: { friendId: userId }
        });
      } catch (e) {
        logger.warn('Friend-accepted notification failed', { userId, requesterId, error: e?.message });
      }
      // Mutual follow edges now exist: credit both users' follow_received XP
      // (verified server-side against each edge, idempotent per follower).
      try {
        const { levelSystemService } = await import('./levelSystemService.js');
        levelSystemService
          .awardExperience({ userId, action: 'follow_received', source: requesterId })
          .catch((err) => logger.warn('mutual-follow XP award failed', { userId, error: err?.message }));
        levelSystemService
          .awardExperience({ userId: requesterId, action: 'follow_received', source: userId })
          .catch((err) => logger.warn('mutual-follow XP award failed', { userId: requesterId, error: err?.message }));
      } catch (e) {
        logger.warn('mutual-follow XP award failed', { error: e?.message });
      }
    }
    if (requesterId && result.success) {
      socialGraphService.applyFollowMutation(requesterId, userId, { isFollowing: true, requestStatus: null, deltaApplied: result.deltaForward || 0 });
      socialGraphService.applyFollowMutation(userId, requesterId, { isFollowing: true, requestStatus: null, deltaApplied: result.deltaReverse || 0 });
      patchWarmConnectionsFollow(userId, requesterId, { isFollowing: true, isMutualFriend: true, requestStatus: null });
    }
    this._invalidateUserCache(requesterId, {
      preserveSafety: true,
      detail: { actorId: userId, targetId: requesterId, action: 'friend_accepted' },
    });
    this._invalidateUserCache(userId, {
      preserveSafety: true,
      detail: { actorId: userId, targetId: requesterId, action: 'friend_accepted' },
    });
    this._notifyFriendRequestsChanged();
    return result;
  }

  async declineFriendRequest(requestId, userId) {
    await this._ensureInitialized();
    const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'friend_requests', requestId);
    const result = await runTransaction(this.firestore, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) throw new Error('Request not found');
      if (snap.data().toUserId !== userId) throw new Error('Not authorized');
      if (snap.data().status !== 'pending') throw new Error('Already processed');
      transaction.update(ref, { status: 'declined', updatedAt: serverTimestamp() });
      return { success: true };
    });
    this._notifyFriendRequestsChanged();
    return result;
  }

  /**
   * Resolve the two deterministic friend-request documents for a profile
   * relationship. This is intentionally a pair of point reads, not two
   * 200-document inbox queries on every profile visit.
   */
  async getFriendRequestStatus(fromUserId, toUserId) {
    if (!fromUserId || !toUserId || fromUserId === toUserId) {
      return { sent: null, received: null };
    }
    await this._ensureInitialized();
    const { doc, getDoc } = await import('firebase/firestore');
    const sentRef = doc(this.firestore, 'friend_requests', `${fromUserId}_${toUserId}`);
    const receivedRef = doc(this.firestore, 'friend_requests', `${toUserId}_${fromUserId}`);
    const [sentRes, receivedRes] = await Promise.allSettled([
      getDoc(sentRef),
      getDoc(receivedRef),
    ]);
    if (sentRes.status === 'rejected') {
      logger.warn('Friend request sent read failed', { fromUserId, toUserId, error: sentRes.reason?.message });
    }
    if (receivedRes.status === 'rejected') {
      logger.warn('Friend request received read failed', { fromUserId, toUserId, error: receivedRes.reason?.message });
    }
    const sentSnap = sentRes.status === 'fulfilled' ? sentRes.value : null;
    const receivedSnap = receivedRes.status === 'fulfilled' ? receivedRes.value : null;
    const sentData = sentSnap?.exists?.() ? { id: sentSnap.id, ...sentSnap.data() } : null;
    const receivedData = receivedSnap?.exists?.() ? { id: receivedSnap.id, ...receivedSnap.data() } : null;
    return {
      sent: sentData?.fromUserId === fromUserId && sentData?.toUserId === toUserId && sentData.status === 'pending' ? sentData : null,
      received: receivedData?.fromUserId === toUserId && receivedData?.toUserId === fromUserId && receivedData.status === 'pending' ? receivedData : null,
    };
  }

  /**
   * Remove a friendship: both directed follow edges, including legacy
   * arbitrary-id duplicates. A friendship is a mutual follow, so a one-sided
   * `unfollow` would leave the other half of the relationship and its counters
   * behind. The transaction removes every edge once and decrements each
   * affected counter exactly once.
   */
  async removeFriend(userId, friendId) {
    if (!userId || !friendId) throw new Error('A friend is required');
    if (userId === friendId) throw new Error('Cannot remove yourself');
    await this._ensureInitialized();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Removing a friend requires a connection.');
    }

    const { doc, runTransaction } = await import('firebase/firestore');
    const countersReady = countersManager._ensure?.() ?? Promise.resolve();
    const [forward, reverse] = await Promise.all([
      this._findFollowEdges(userId, friendId, { strict: true }),
      this._findFollowEdges(friendId, userId, { strict: true }),
    ]);
    const forwardIds = new Set([`${userId}_${friendId}`, ...forward.map((edge) => edge.id)]);
    const reverseIds = new Set([`${friendId}_${userId}`, ...reverse.map((edge) => edge.id)]);
    const forwardRefs = [...forwardIds].map((id) => doc(this.firestore, 'follows', id));
    const reverseRefs = [...reverseIds].map((id) => doc(this.firestore, 'follows', id));
    await countersReady;

    const result = await runTransaction(this.firestore, async (transaction) => {
      const forwardSnaps = [];
      for (const ref of forwardRefs) forwardSnaps.push(await transaction.get(ref));
      const reverseSnaps = [];
      for (const ref of reverseRefs) reverseSnaps.push(await transaction.get(ref));

      let removedForward = 0;
      let removedReverse = 0;
      forwardSnaps.forEach((snap, index) => {
        if (!snap.exists()) return;
        transaction.delete(forwardRefs[index]);
        removedForward += 1;
      });
      reverseSnaps.forEach((snap, index) => {
        if (!snap.exists()) return;
        transaction.delete(reverseRefs[index]);
        removedReverse += 1;
      });
      if (removedForward === 0 && removedReverse === 0) {
        return { success: true, alreadyNotFriends: true, removedForward: 0, removedReverse: 0 };
      }
      if (removedForward > 0) {
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${friendId}`, field: 'followerCount', amount: -removedForward });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${userId}`, field: 'followingCount', amount: -removedForward });
      }
      if (removedReverse > 0) {
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${userId}`, field: 'followerCount', amount: -removedReverse });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${friendId}`, field: 'followingCount', amount: -removedReverse });
      }
      return { success: true, removedForward, removedReverse };
    });

    const removedForward = Number(result?.removedForward) || 0;
    const removedReverse = Number(result?.removedReverse) || 0;
    if (removedForward > 0) {
      countersManager.invalidate({ docPath: `users/${friendId}`, field: 'followerCount', preserveOptimistic: true, delta: -removedForward });
      countersManager.invalidate({ docPath: `users/${userId}`, field: 'followingCount', preserveOptimistic: true, delta: -removedForward });
      socialGraphService.applyFollowMutation(userId, friendId, { isFollowing: false, requestStatus: null, deltaApplied: -removedForward });
    }
    if (removedReverse > 0) {
      countersManager.invalidate({ docPath: `users/${userId}`, field: 'followerCount', preserveOptimistic: true, delta: -removedReverse });
      countersManager.invalidate({ docPath: `users/${friendId}`, field: 'followingCount', preserveOptimistic: true, delta: -removedReverse });
      socialGraphService.applyFollowMutation(friendId, userId, { isFollowing: false, requestStatus: null, deltaApplied: -removedReverse });
    }
    patchWarmConnectionsFollow(userId, friendId, { isFollowing: false, isMutualFriend: false, requestStatus: null });
    patchWarmConnectionsFollow(friendId, userId, { isFollowing: false, isMutualFriend: false, requestStatus: null });
    this._invalidateUserCache(userId, {
      preserveSafety: true,
      detail: { actorId: userId, targetId: friendId, action: 'unfriend' },
    });
    this._invalidateUserCache(friendId, {
      preserveSafety: true,
      detail: { actorId: userId, targetId: friendId, action: 'unfriend' },
    });
    this._emitFollowChanged(userId, friendId, 'none');
    this._emitFollowChanged(friendId, userId, 'none');
    return result;
  }

  async getFriendRequests(userId, type = 'received', options = {}) {
    if (!userId) return { success: true, requests: [] };
    const hydrateProfiles = options?.hydrateProfiles !== false;
    const inflightKey = `friend_requests_${userId}_${type}_${hydrateProfiles ? 'full' : 'ids'}`;
    if (this.inFlightRequests.has(inflightKey)) {
      return this.inFlightRequests.get(inflightKey);
    }

    const reqPromise = (async () => {
      await this._ensureInitialized();
      const { collection, query, where, getDocs, limit: fLimit } = await import('firebase/firestore');
      const field = type === 'received' ? 'toUserId' : 'fromUserId';
      const snap = await getDocs(query(
        collection(this.firestore, 'friend_requests'),
        where(field, '==', userId),
        where('status', '==', 'pending'),
        fLimit(200)
      ));
      // A block is terminal: a pending friend request from a blocked party (or a
      // party who blocked the viewer) must not stay actionable in the inbox.
      const hidden = await this._blockedPairIds(userId);
      const otherField = type === 'received' ? 'fromUserId' : 'toUserId';
      const rawRequests = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(r => !hidden.has(r[otherField]));

      if (!hydrateProfiles || rawRequests.length === 0) {
        return { success: true, requests: rawRequests };
      }

      const otherIds = [...new Set(rawRequests.map(r => r[otherField]).filter(Boolean))];
      let hydrated = new Map();
      if (otherIds.length > 0) {
        try {
          const hydratedList = await socialGraphService.hydrateProfiles(otherIds, { viewerId: userId, withPresence: false, withCounts: true });
          hydrated = new Map((Array.isArray(hydratedList) ? hydratedList : []).map((p) => [p?.uid || p?.id, p]));
        } catch (e) {
          logger.warn('Friend request profile hydration failed', { userId, error: e?.message });
        }
      }

      const requests = rawRequests.map((req) => {
        const peerId = req[otherField];
        const peer = hydrated.get(peerId) || null;
        if (!peer) return req;
        const peerName = resolveActorName([peer.displayName, peer.username, req.fromUserDisplayName], peerId);
        return {
          ...req,
          ...(type === 'received'
            ? {
                fromUserDisplayName: peerName,
                fromUserUsername: peer.username || '',
                fromUserPhotoURL: peer.photoURL || req.fromUserPhotoURL || null,
                fromUserLevel: peer.level ?? null,
              }
            : {
                toUserDisplayName: peerName,
                toUserUsername: peer.username || '',
                toUserPhotoURL: peer.photoURL || null,
                toUserLevel: peer.level ?? null,
              }),
          peerProfile: peer,
        };
      });

      return { success: true, requests };
    })();

    this.inFlightRequests.set(inflightKey, reqPromise);
    try {
      return await reqPromise;
    } finally {
      if (this.inFlightRequests.get(inflightKey) === reqPromise) {
        this.inFlightRequests.delete(inflightKey);
      }
    }
  }

  /** Every document id backing one logical pair edge (canonical + legacy). */
  async _findPairEdgeDocs(collectionName, actorField, otherField, actorId, otherId) {
    await this._ensureInitialized();
    const { collection, query, where, getDocs, limit: fLimit } = await import('firebase/firestore');
    const snap = await getDocs(query(
      collection(this.firestore, collectionName),
      where(actorField, '==', actorId),
      fLimit(500)
    ));
    return snap.docs
      .filter((d) => d.data()?.[otherField] === otherId)
      .map((d) => ({ id: d.id, ...d.data() }));
  }

  /** Delete the canonical id and every legacy duplicate for one pair edge. */
  async _deletePairEdgeDocs(collectionName, actorField, otherField, actorId, otherId, canonicalId) {
    const { doc, deleteDoc } = await import('firebase/firestore');
    let ids = [canonicalId];
    try {
      const edges = await this._findPairEdgeDocs(collectionName, actorField, otherField, actorId, otherId);
      ids = [...new Set([canonicalId, ...edges.map((e) => e.id)])];
    } catch (error) {
      logIgnored('src/services/userService.js:blockUser-delete-edges')(error);
    }
    await Promise.all(ids.map((id) => deleteDoc(doc(this.firestore, collectionName, id)).catch(
      (error) => logIgnored('src/services/userService.js:delete-edge')(error)
    )));
  }

  async blockUser(blockerId, blockedId) {
    if (blockerId === blockedId) throw new Error('Cannot block yourself');
    await this._ensureInitialized();
    const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
    const blockRef = doc(this.firestore, 'blocks', `${blockerId}_${blockedId}`);

    // First check if already blocked to avoid unnecessary transaction
    const existingBlock = await this.isBlocked(blockerId, blockedId);
    if (existingBlock.blocked) return { success: true, alreadyBlocked: true };

    // A pending follow request survives a block and still sits in the owner's
    // inbox; approving it later would create an edge to the blocked account.
    // Clear both directions, including legacy arbitrary-id duplicates, in the
    // same transaction.
    const reqA = doc(this.firestore, 'follow_requests', `${blockerId}_${blockedId}`);
    const reqB = doc(this.firestore, 'follow_requests', `${blockedId}_${blockerId}`);
    // Friend requests cannot be deleted (`allow delete: if false`), but a
    // pending row stays actionable/notification-bearing after a block. Close
    // both directions with the transition each party is allowed to make.
    const friendReqA = doc(this.firestore, 'friend_requests', `${blockerId}_${blockedId}`);
    const friendReqB = doc(this.firestore, 'friend_requests', `${blockedId}_${blockerId}`);
    const outEdges = await this._findFollowEdges(blockerId, blockedId);
    const inEdges = await this._findFollowEdges(blockedId, blockerId);
    const outRefs = [...new Set([`${blockerId}_${blockedId}`, ...outEdges.map((e) => e.id)])]
      .map((id) => doc(this.firestore, 'follows', id));
    const inRefs = [...new Set([`${blockedId}_${blockerId}`, ...inEdges.map((e) => e.id)])]
      .map((id) => doc(this.firestore, 'follows', id));

    const result = await runTransaction(this.firestore, async (transaction) => {
      const outSnaps = [];
      for (const ref of outRefs) outSnaps.push(await transaction.get(ref));
      const inSnaps = [];
      for (const ref of inRefs) inSnaps.push(await transaction.get(ref));
      const r1 = await transaction.get(reqA);
      const r2 = await transaction.get(reqB);
      const fr1 = await transaction.get(friendReqA);
      const fr2 = await transaction.get(friendReqB);

      transaction.set(blockRef, { blockerId, blockedId, createdAt: serverTimestamp() });
      if (r1.exists()) transaction.delete(reqA);
      if (r2.exists()) transaction.delete(reqB);
      if (fr1.exists() && fr1.data()?.status === 'pending') {
        transaction.update(friendReqA, { status: 'cancelled', updatedAt: serverTimestamp() });
      }
      if (fr2.exists() && fr2.data()?.status === 'pending') {
        transaction.update(friendReqB, { status: 'blocked', updatedAt: serverTimestamp() });
      }
      let outRemoved = 0;
      outSnaps.forEach((snap, index) => {
        if (!snap.exists()) return;
        transaction.delete(outRefs[index]);
        outRemoved += 1;
      });
      let inRemoved = 0;
      inSnaps.forEach((snap, index) => {
        if (!snap.exists()) return;
        transaction.delete(inRefs[index]);
        inRemoved += 1;
      });
      if (outRemoved > 0) {
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${blockerId}`, field: 'followingCount', amount: -outRemoved });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${blockedId}`, field: 'followerCount', amount: -outRemoved });
      }
      if (inRemoved > 0) {
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${blockedId}`, field: 'followingCount', amount: -inRemoved });
        await countersManager.incrementInTransaction(transaction, { docPath: `users/${blockerId}`, field: 'followerCount', amount: -inRemoved });
      }
      return { success: true, outRemoved, inRemoved };
    });
    countersManager.invalidate({ docPath: `users/${blockerId}`, field: 'followingCount', delta: -result.outRemoved });
    countersManager.invalidate({ docPath: `users/${blockedId}`, field: 'followerCount', delta: -result.outRemoved });
    countersManager.invalidate({ docPath: `users/${blockedId}`, field: 'followingCount', delta: -result.inRemoved });
    countersManager.invalidate({ docPath: `users/${blockerId}`, field: 'followerCount', delta: -result.inRemoved });

    // A follow committed between the transaction's read and commit does not
    // conflict with the block (it is a new document). Sweep once after the
    // block is durable; from here the follow-create rule sees the block and
    // rejects any later edge, so this closes the race instead of narrowing it.
    try {
      const [residualOut, residualIn] = await Promise.all([
        this._findFollowEdges(blockerId, blockedId),
        this._findFollowEdges(blockedId, blockerId),
      ]);
      const residual = [
        ...residualOut.map((e) => ({ edge: e, outgoing: true })),
        ...residualIn.map((e) => ({ edge: e, outgoing: false })),
      ];
      if (residual.length > 0) {
        const { doc: docFn, deleteDoc } = await import('firebase/firestore');
        await Promise.all(residual.map(({ edge }) => deleteDoc(docFn(this.firestore, 'follows', edge.id)).catch(
          (error) => logIgnored('src/services/userService.js:block-residual-follow')(error)
        )));
        const outCount = residual.filter((r) => r.outgoing).length;
        const inCount = residual.length - outCount;
        if (outCount > 0) {
          await countersManager.increment({ docPath: `users/${blockerId}`, field: 'followingCount', amount: -outCount });
          await countersManager.increment({ docPath: `users/${blockedId}`, field: 'followerCount', amount: -outCount });
        }
        if (inCount > 0) {
          await countersManager.increment({ docPath: `users/${blockedId}`, field: 'followingCount', amount: -inCount });
          await countersManager.increment({ docPath: `users/${blockerId}`, field: 'followerCount', amount: -inCount });
        }
        countersManager.invalidate({ docPath: `users/${blockerId}`, field: 'followingCount' });
        countersManager.invalidate({ docPath: `users/${blockedId}`, field: 'followerCount' });
        countersManager.invalidate({ docPath: `users/${blockedId}`, field: 'followingCount' });
        countersManager.invalidate({ docPath: `users/${blockerId}`, field: 'followerCount' });
      }
    } catch (residualErr) {
      logger.warn('[userService] post-block follow sweep failed', { error: residualErr?.message });
    }
    auditLogger.log('social.block', { userId: blockerId, meta: { blockedId } });
    this.cache.delete(`block_${blockerId}_${blockedId}`);
    this.cache.delete(`block_${blockedId}_${blockerId}`);
    this._invalidateUserCache(blockerId);
    this._invalidateUserCache(blockedId);
    socialGraphService.applySafetyMutation(blockerId, blockedId, 'block', true);
    invalidateWarmFeedsForAuthor(blockerId, blockedId);
    invalidateWarmFeedsForAuthor(blockedId, blockerId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: blockerId, targetId: blockedId, action: 'block' } }));
    }
    return result;
  }

  async unblockUser(blockerId, blockedId) {
    await this._ensureInitialized();
    // A point read/delete of an absent block edge is denied by the
    // `resource.data` rule, so the idempotent "already unblocked" answer comes
    // from the spine's actor-scoped read (N033).
    const { blocked } = await this.isBlocked(blockerId, blockedId);
    if (!blocked) {
      this._invalidateUserCache(blockerId);
      this._invalidateUserCache(blockedId);
      return { success: true, alreadyUnblocked: true };
    }
    await this._deletePairEdgeDocs('blocks', 'blockerId', 'blockedId', blockerId, blockedId, `${blockerId}_${blockedId}`);
    this.cache.delete(`block_${blockerId}_${blockedId}`);
    this.cache.delete(`block_${blockedId}_${blockerId}`);
    this._invalidateUserCache(blockerId);
    this._invalidateUserCache(blockedId);
    socialGraphService.applySafetyMutation(blockerId, blockedId, 'block', false);
    invalidateWarmFeedsForAuthor(blockerId, blockedId);
    invalidateWarmFeedsForAuthor(blockedId, blockerId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: blockerId, targetId: blockedId, action: 'unblock' } }));
    }
    return { success: true };
  }

  async isBlocked(blockerId, blockedId) {
    if (!blockerId || !blockedId || blockerId === blockedId || blockerId === 'undefined' || blockedId === 'undefined' || blockerId === 'null' || blockedId === 'null') {
      return { success: true, blocked: false };
    }
    const cacheKey = `block_${blockerId}_${blockedId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data;
    }
    try {
      await this._ensureInitialized();
      // Actor-scoped list read (not a point read): a missing block edge denies a
      // point read under the `resource.data` rule, which would fail open here.
      // When checking whether `blockerId` blocked `blockedId` from `blockedId`'s
      // signed-in session, evaluate `getRelationship` from `blockedId`'s view so
      // `mutes`/`restricts`/`follow_requests` for `blockerId` are not queried.
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const authUid = this.auth?.currentUser?.uid || null;
      const graph = getSocialGraphService();
      const reversePerspective = Boolean(authUid && authUid !== blockerId && authUid === blockedId);
      const edge = reversePerspective
        ? await graph.getRelationship(blockedId, blockerId)
        : await graph.getRelationship(blockerId, blockedId);
      const result = {
        success: true,
        blocked: Boolean(reversePerspective ? edge.isBlockedBy : edge.isBlocking),
      };
      this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
    } catch (err) {
      // This result gates follow/friend-request writes. Returning blocked:false
      // on a failed graph read would fail open.
      logger.warn('[UserService] Block check failed; refusing the operation', { blockerId, blockedId, error: err?.message });
      throw err;
    }
  }

  async getBlockedUsers(userId, options = {}) {
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listConnections(userId, 'blocked', {
      viewerId: userId,
      limit: options.limit ?? 100,
      startAfter: options.startAfter ?? null,
    });
    return {
      success: true,
      blockedUsers: res.connections,
      hasMore: Boolean(res.hasMore),
      nextCursor: res.nextCursor || null,
    };
  }

  /**
   * Ids of users blocked in EITHER direction (the viewer blocks them, or they
   * block the viewer). A block is a mutual denial, so a surface that hides
   * blocked content must hide both sides — reading only the outgoing direction
   * let someone who blocked the viewer keep leaving content the viewer saw
   * (comments; the feed and search already read both directions).
   */
  async getBlockedUserIds(userId) {
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const ids = await getSocialGraphService().getBlockedPairIds(userId);
    return { success: true, ids: [...ids] };
  }

  async muteUser(muterId, mutedId) {
    if (muterId === mutedId) throw new Error('Cannot mute yourself');
    await this._ensureInitialized();
    const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'mutes', `${muterId}_${mutedId}`);
    await setDoc(ref, { muterId, mutedId, createdAt: serverTimestamp() });
    // Drop the spine's cached edge so the mute is visible immediately, then
    // record the local answer for the fast isMuted() path.
    this._invalidateUserCache(muterId);
    socialGraphService.applySafetyMutation(muterId, mutedId, 'mute', true);
    invalidateWarmFeedsForAuthor(muterId, mutedId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: muterId, targetId: mutedId, action: 'mute' } }));
    }
    const cacheKey = `mute_${muterId}_${mutedId}`;
    this.cache.set(cacheKey, { data: { success: true, muted: true }, timestamp: Date.now() });
    return { success: true };
  }

  async unmuteUser(muterId, mutedId) {
    if (!muterId || !mutedId || muterId === mutedId) return { success: true, alreadyUnmuted: true };
    await this._ensureInitialized();
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const edge = await getSocialGraphService().getRelationship(muterId, mutedId);
    if (!edge.isMuted) {
      this._invalidateUserCache(muterId);
      const cacheKey = `mute_${muterId}_${mutedId}`;
      this.cache.set(cacheKey, { data: { success: true, muted: false }, timestamp: Date.now() });
      return { success: true, alreadyUnmuted: true };
    }
    await this._deletePairEdgeDocs('mutes', 'muterId', 'mutedId', muterId, mutedId, `${muterId}_${mutedId}`);
    this._invalidateUserCache(muterId);
    socialGraphService.applySafetyMutation(muterId, mutedId, 'mute', false);
    invalidateWarmFeedsForAuthor(muterId, mutedId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: muterId, targetId: mutedId, action: 'unmute' } }));
    }
    const cacheKey = `mute_${muterId}_${mutedId}`;
    this.cache.set(cacheKey, { data: { success: true, muted: false }, timestamp: Date.now() });
    return { success: true };
  }

  async isMuted(muterId, mutedId) {
    if (!muterId || !mutedId || muterId === mutedId) return { success: true, muted: false };
    const cacheKey = `mute_${muterId}_${mutedId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data;
    }
    try {
      await this._ensureInitialized();
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(muterId, mutedId);
      const result = { success: true, muted: edge.isMuted };
      this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
    } catch (error) {
      logger.warn('[UserService] Mute status unavailable', { error: error?.message });
      return { success: false, muted: false, unavailable: true };
    }
  }

  async getMutedUsers(userId, options = {}) {
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listConnections(userId, 'muted', {
      viewerId: userId,
      limit: options.limit ?? 100,
      startAfter: options.startAfter ?? null,
    });
    return {
      success: true,
      mutedUsers: res.connections,
      hasMore: Boolean(res.hasMore),
      nextCursor: res.nextCursor || null,
    };
  }

  async restrictUser(restricterId, restrictedId) {
    if (restricterId === restrictedId) throw new Error('Cannot restrict yourself');
    await this._ensureInitialized();
    const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
    const ref = doc(this.firestore, 'restricts', `${restricterId}_${restrictedId}`);
    await setDoc(ref, { restricterId, restrictedId, createdAt: serverTimestamp() });
    this._invalidateUserCache(restricterId);
    socialGraphService.applySafetyMutation(restricterId, restrictedId, 'restrict', true);
    invalidateWarmFeedsForAuthor(restricterId, restrictedId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: restricterId, targetId: restrictedId, action: 'restrict' } }));
    }
    const cacheKey = `restrict_${restricterId}_${restrictedId}`;
    this.cache.set(cacheKey, { data: { success: true, restricted: true }, timestamp: Date.now() });
    return { success: true };
  }

  async unrestrictUser(restricterId, restrictedId) {
    if (!restricterId || !restrictedId || restricterId === restrictedId) return { success: true, alreadyUnrestricted: true };
    await this._ensureInitialized();
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const edge = await getSocialGraphService().getRelationship(restricterId, restrictedId);
    if (!edge.isRestricted) {
      this._invalidateUserCache(restricterId);
      const cacheKey = `restrict_${restricterId}_${restrictedId}`;
      this.cache.set(cacheKey, { data: { success: true, restricted: false }, timestamp: Date.now() });
      return { success: true, alreadyUnrestricted: true };
    }
    await this._deletePairEdgeDocs('restricts', 'restricterId', 'restrictedId', restricterId, restrictedId, `${restricterId}_${restrictedId}`);
    this._invalidateUserCache(restricterId);
    socialGraphService.applySafetyMutation(restricterId, restrictedId, 'restrict', false);
    invalidateWarmFeedsForAuthor(restricterId, restrictedId);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('arvdoul:author_hidden', { detail: { actorId: restricterId, targetId: restrictedId, action: 'unrestrict' } }));
    }
    const cacheKey = `restrict_${restricterId}_${restrictedId}`;
    this.cache.set(cacheKey, { data: { success: true, restricted: false }, timestamp: Date.now() });
    return { success: true };
  }

  async isRestricted(restricterId, restrictedId) {
    if (!restricterId || !restrictedId || restricterId === restrictedId) return { success: true, restricted: false };
    const cacheKey = `restrict_${restricterId}_${restrictedId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data;
    }
    try {
      await this._ensureInitialized();
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const edge = await getSocialGraphService().getRelationship(restricterId, restrictedId);
      const result = { success: true, restricted: edge.isRestricted };
      this.cache.set(cacheKey, { data: result, timestamp: Date.now() });
      return result;
    } catch (error) {
      logger.warn('[UserService] Restrict status unavailable', { error: error?.message });
      return { success: false, restricted: false, unavailable: true };
    }
  }

  async getRestrictedUsers(userId, options = {}) {
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const res = await getSocialGraphService().listConnections(userId, 'restricted', {
      viewerId: userId,
      limit: options.limit ?? 100,
      startAfter: options.startAfter ?? null,
    });
    return {
      success: true,
      restrictedUsers: res.connections,
      hasMore: Boolean(res.hasMore),
      nextCursor: res.nextCursor || null,
    };
  }

  // Routed through the reportContent callable so rate limiting, de-duplication
  // and the report record shape match every other report type.
  async reportUser(reporterId, reportedId, reason, details = '') {
    await this._ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const data = await callFunction(FUNCTIONS.REPORT_USER, { targetId: reportedId, reason, details });
    return { success: true, ...(data || {}) };
  }

  // The server-side cascade is the only thing that actually deletes the
  // account, so its result is authoritative: if the callable fails we surface
  // the failure rather than reporting a deletion that never happened.
  async deleteAccount(userId) {
    await this._ensureInitialized();
    const { callFunction, FUNCTIONS } = await import('./callableService.js');

    const data = await callFunction(FUNCTIONS.DELETE_USER_DATA, { userId });
    const status = data?.status || 'success';
    const completed = data?.success !== false && status === 'completely_deleted';

    // Sign out when either the full cascade completed or the server confirms
    // the Firebase Auth identity was already deleted. The Supabase lifecycle
    // path can delete the credential while Firestore/media cleanup remains
    // pending; keeping that now-invalid session alive would strand the client.
    const authIdentityDeleted = data?.authUserDeleted === true || data?.deleted === true;
    if (completed || authIdentityDeleted) {
      try {
        const { getAuth, signOut } = await import('firebase/auth');
        const auth = getAuth();
        if (auth.currentUser?.uid === userId) await signOut(auth);
      } catch (signOutError) {
        logger.warn('Sign-out after account deletion failed', signOutError);
      }
    }

    if (!completed) {
      this._invalidateUserCache(userId);
      return {
        success: false,
        status,
        pendingCleanup: true,
        authIdentityDeleted,
        message: data?.message || 'Deletion started but cleanup has not finished yet.',
      };
    }

    this._invalidateUserCache(userId);
    return { success: true, ...(data || {}), message: 'Account deleted.' };
  }

  async searchUsers(queryStr, options = {}) {
    try {
      const { searchUsers: extSearch } = await import('./searchService.js');
      return await extSearch(queryStr, options);
    } catch (_) {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      // Tokenized fallback: treat each word as token and use array-contains-any if possible
      const tokens = queryStr.toLowerCase().split(/\s+/).filter(t => t.length >= 2).slice(0, 5);
      let users = [];
      if (tokens.length) {
        const snap = await getDocs(query(
          collection(this.firestore, 'users'),
          where('searchTokens', 'array-contains-any', tokens),
          limit(options.limit || 10)
        ));
        users = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      } else {
        const snap = await getDocs(query(
          collection(this.firestore, 'users'),
          where('username', '>=', queryStr.toLowerCase()),
          where('username', '<=', queryStr.toLowerCase() + '\uf8ff'),
          orderBy('username'),
          limit(options.limit || 10)
        ));
        users = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      }
      // The primary path (searchService) filters blocked pairs; this fallback
      // must too, or a blocked user reappears in the mention/people picker
      // whenever Algolia is unavailable. A block hides both directions.
      const viewerId = options.userId ||
        (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) || null;
      if (viewerId) {
        // The fallback must hide muted authors too, not only blocked pairs; the
        // primary search path already applies the full hidden set.
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const hidden = await getSocialGraphService().getHiddenAuthorIds(viewerId);
        if (hidden.size) users = users.filter((u) => !hidden.has(u.id));
      }
      // Hydrate avatars
      for (const u of users) {
        u.photoURL = this.getAvatarUrl(u.id, u.displayName || u.username, u.photoURL);
      }
      return { success: true, users };
    }
  }

  async updateLastActive(userId, { skipActiveDay = false } = {}) {
    try {
      await this._ensureInitialized();
      const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
      // Presence is its own scope-gated document (user_presence/{uid}); the
      // world-readable users/{uid} doc must not carry isOnline/lastActive (N321).
      await setDoc(
        doc(this.firestore, 'user_presence', userId),
        { isOnline: true, lastActive: serverTimestamp(), updatedAt: serverTimestamp() },
        { merge: true }
      );
      if (!skipActiveDay) {
        const todayStr = new Date().toISOString().slice(0, 10);
        if (!this._hasRecordedActiveDay(userId, todayStr)) {
          await this._recordActiveDayOnce(userId, todayStr);
        }
      }
    } catch (e) {
      logger.warn('updateLastActive failed; presence may be stale', { userId, error: e?.message });
    }
  }

  async setOfflinePresence(userId) {
    if (!userId) return;
    try {
      await this._ensureInitialized();
      const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
      await setDoc(
        doc(this.firestore, 'user_presence', userId),
        { isOnline: false, lastActive: serverTimestamp(), updatedAt: serverTimestamp() },
        { merge: true }
      );
    } catch (e) {
      logger.debug('setOfflinePresence failed', { userId, error: e?.message });
    }
  }

  async markProfileComplete(userId) {
    await this._ensureInitialized();
    const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore');
    await updateDoc(doc(this.firestore, 'users', userId), {
      isProfileComplete: true, profileCompletedAt: serverTimestamp()
    });
    this._invalidateUserCache(userId, { preserveSafety: true, skipFeedInvalidation: true, emitConnectionsMutated: false });
    return { success: true };
  }

  async updateUserAvatar(userId, photoURL) {
    return this.updateUserProfile(userId, { photoURL });
  }

  async resetToDefaultAvatar(userId) {
    const profile = await this.getUserProfile(userId);
    const defaultAvatar = this.getAvatarUrl(userId, profile?.displayName || profile?.username, null);
    await this.updateUserProfile(userId, {
      photoURL: defaultAvatar,
      metadata: { hasCustomAvatar: false, avatarResetAt: new Date().toISOString() }
    });
    this.avatarCache.set(`avatar_${userId}`, defaultAvatar);
    return { success: true };
  }

  async getUserPublicKey(userId) {
    const profile = await this.getUserProfile(userId);
    return profile?.publicKey || null;
  }

  _cleanupExpiredCache() {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > USER_CONFIG.CACHE_EXPIRY) {
        this.cache.delete(key);
      }
    }
    if (this.cache.size > USER_CONFIG.CACHE_MAX_ENTRIES) {
      const entries = Array.from(this.cache.entries()).sort((a, b) => a[1].timestamp - b[1].timestamp);
      const toDelete = entries.slice(0, this.cache.size - USER_CONFIG.CACHE_MAX_ENTRIES);
      for (const [key] of toDelete) this.cache.delete(key);
    }
    const cutoff = now - 30 * 60 * 1000;
    for (const [key, timestamp] of this.usernameAttempts.entries()) {
      if (timestamp < cutoff) this.usernameAttempts.delete(key);
    }
  }

  clearCache(userId = null) {
    if (userId) {
      this._invalidateUserCache(userId);
    } else {
      this.cache.clear();
      this.avatarCache.clear();
      this.recommendationCache.clear();
      this.usernameAttempts.clear();
    }
  }

  destroy() {
    if (this._cacheCleanupInterval) clearInterval(this._cacheCleanupInterval);
    this.clearCache();
    this.initialized = false;
  }
}

let serviceInstance = null;
export function getUserService() {
  if (!serviceInstance) serviceInstance = new ProfessionalUserService();
  return serviceInstance;
}

// Profile
export const getUserProfile = (uid, reqId) => getUserService().getUserProfile(uid, reqId);
export const createUserProfile = (uid, data) => getUserService().createUserProfile(uid, data);
export const updateUserProfile = (uid, updates) => getUserService().updateUserProfile(uid, updates);
export const isProfileComplete = (uid) => getUserService().isProfileComplete(uid);
export const uploadAvatar = (uid, file) => getUserService().uploadAvatar(uid, file);

// Avatar
export const generateDefaultAvatar = (uid, name) => getUserService().generateDefaultAvatar(uid, name);
export const getAvatarUrl = (uid, name, existing) => getUserService().getAvatarUrl(uid, name, existing);
export const updateUserAvatar = (uid, url) => getUserService().updateUserAvatar(uid, url);
export const resetToDefaultAvatar = (uid) => getUserService().resetToDefaultAvatar(uid);

// Username
export const checkUsernameAvailability = (name, exclude) => getUserService().checkUsernameAvailability(name, exclude);
export const generateUniqueUsername = (base, exclude) => getUserService().generateUniqueUsername(base, exclude);

// Economy
export const addCoins = (uid, amount, reason) => getUserService().addCoins(uid, amount, reason);

// Social
export const followUser = (fid, tid) => getUserService().followUser(fid, tid);
export const unfollowUser = (fid, tid) => getUserService().unfollowUser(fid, tid);
export const getFollowStatus = (fid, tid, opts) => getUserService().getFollowStatus(fid, tid, opts);
export const getFollowStates = (viewerId, targetIds) => getUserService().getFollowStates(viewerId, targetIds);
export const getFollowRequests = (uid, opts) => getUserService().getFollowRequests(uid, opts);
export const getFollowRequestStatus = (from, to) => getUserService().getFollowRequestStatus(from, to);
export const approveFollowRequest = (reqId, ownerId) => getUserService().approveFollowRequest(reqId, ownerId);
export const declineFollowRequest = (reqId, ownerId) => getUserService().declineFollowRequest(reqId, ownerId);
export const cancelFollowRequest = (from, to) => getUserService().cancelFollowRequest(from, to);
export const checkFollowStatus = (fid, tid) => getUserService().checkFollowStatus(fid, tid);
export const getRelationshipState = (a, b) => getUserService().getRelationshipState(a, b);
export const getFriends = (uid, opts) => getUserService().getFriends(uid, opts);
export const getFollowers = (uid, opts) => getUserService().getFollowers(uid, opts);
export const getFollowing = (uid, opts) => getUserService().getFollowing(uid, opts);
export const getMutualFriends = (uid, otherId) => getUserService().getMutualFriends(uid, otherId);
export const getFriendRecommendations = (uid, limit) => getUserService().getFriendRecommendations(uid, limit);
export const getSuggestions = (uid, limit) => getUserService().getSuggestions(uid, limit);

// Friend Requests
export const sendFriendRequest = (from, to) => getUserService().sendFriendRequest(from, to);
export const acceptFriendRequest = (reqId, uid) => getUserService().acceptFriendRequest(reqId, uid);
export const declineFriendRequest = (reqId, uid) => getUserService().declineFriendRequest(reqId, uid);
export const removeFriend = (uid, friendId) => getUserService().removeFriend(uid, friendId);
export const cancelFriendRequest = (from, to) => getUserService().cancelFriendRequest(from, to);
export const areFriends = (a, b) => getUserService().areFriends(a, b);
export const getFriendRequests = (uid, type, opts) => getUserService().getFriendRequests(uid, type, opts);

// Blocking
export const blockUser = (bid, bd) => getUserService().blockUser(bid, bd);
export const unblockUser = (bid, bd) => getUserService().unblockUser(bid, bd);
export const isBlocked = (bid, bd) => getUserService().isBlocked(bid, bd);
export const getBlockedUsers = (uid, opts) => getUserService().getBlockedUsers(uid, opts);
export const getBlockedUserIds = (uid) => getUserService().getBlockedUserIds(uid);
export const muteUser = (mid, md) => getUserService().muteUser(mid, md);
export const unmuteUser = (mid, md) => getUserService().unmuteUser(mid, md);
export const isMuted = (mid, md) => getUserService().isMuted(mid, md);
export const getMutedUsers = (uid, opts) => getUserService().getMutedUsers(uid, opts);
export const restrictUser = (rid, rd) => getUserService().restrictUser(rid, rd);
export const unrestrictUser = (rid, rd) => getUserService().unrestrictUser(rid, rd);
export const isRestricted = (rid, rd) => getUserService().isRestricted(rid, rd);
export const getRestrictedUsers = (uid, opts) => getUserService().getRestrictedUsers(uid, opts);

// Reporting
export const reportUser = (rid, reportedId, reason, details) => getUserService().reportUser(rid, reportedId, reason, details);

// Account
export const deleteAccount = (uid) => getUserService().deleteAccount(uid);

// Search
export const searchUsers = (q, opts) => getUserService().searchUsers(q, opts);
export const getUserByUsername = (username) => getUserService().getUserByUsername(username);
export const resolveQrIdentity = (target) => getUserService().resolveQrIdentity(target);

// Verification
export const submitVerificationApplication = (uid, data) => getUserService().submitVerificationApplication(uid, data);
export const getVerificationApplication = (uid) => getUserService().getVerificationApplication(uid);

// Activity
export const updateLastActive = (uid) => getUserService().updateLastActive(uid);
export const markProfileComplete = (uid) => getUserService().markProfileComplete(uid);

// E2EE
export const getUserPublicKey = (uid) => getUserService().getUserPublicKey(uid);

// Cache
export const clearUserCache = (uid) => getUserService().clearCache(uid);

const userServiceExport = Object.assign(getUserService, {
  getUserService,
  getUserProfile,
  createUserProfile,
  updateUserProfile,
  isProfileComplete,
  uploadAvatar,
  generateDefaultAvatar,
  getAvatarUrl,
  updateUserAvatar,
  resetToDefaultAvatar,
  checkUsernameAvailability,
  generateUniqueUsername,
  addCoins,
  followUser,
  unfollowUser,
  getFollowStatus,
  getFollowStates,
  getFollowRequests,
  getFollowRequestStatus,
  approveFollowRequest,
  declineFollowRequest,
  cancelFollowRequest,
  checkFollowStatus,
  getRelationshipState,
  getFriends,
  getFollowers,
  getFollowing,
  getMutualFriends,
  getFriendRecommendations,
  getSuggestions,
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  removeFriend,
  cancelFriendRequest,
  areFriends,
  getFriendRequests,
  blockUser,
  unblockUser,
  isBlocked,
  getBlockedUsers,
  getBlockedUserIds,
  muteUser,
  unmuteUser,
  isMuted,
  getMutedUsers,
  restrictUser,
  unrestrictUser,
  isRestricted,
  getRestrictedUsers,
  reportUser,
  deleteAccount,
  searchUsers,
  getUserByUsername,
  submitVerificationApplication,
  getVerificationApplication,
  updateLastActive,
  markProfileComplete,
  getUserPublicKey,
  clearUserCache,
});

export default userServiceExport;