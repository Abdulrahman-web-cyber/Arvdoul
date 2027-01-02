// src/services/communityService.js

import { getFirestoreInstance } from '../firebase/firebase.js';
import { collection, doc, getDoc, getDocs, setDoc, query, where, orderBy, limit, startAfter, onSnapshot } from "firebase/firestore";
import { callFunction, FUNCTIONS } from './callableService.js';
import { logger } from '../utils/Logger.js';
import { unknownNumber } from '../lib/unknownNumber.js';
import { countersManager } from '../utils/CountersManager.js';
import { cacheManager } from '../utils/CacheManager.js';
import {
  readWarmCommunities,
  readWarmCommunity,
  removeWarmCommunities,
  removeWarmCommunity,
  writeWarmCommunities,
  writeWarmCommunity,
} from '../utils/localContentCache.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

const COMMUNITIES_PER_PAGE = 20;
// Hard ceiling for any single community read; a per-user membership list is
// bounded so a user in thousands of communities cannot pull them all at once.
const MAX_COMMUNITY_READ = 200;
// Pages of 20 scanned per search request (100 docs); "Load More" continues.
const COMMUNITIES_SEARCH_MAX_PAGES = 5;

const MY_COMMUNITIES_CACHE_TTL_MS = 2 * 60 * 1000;

class CommunityService {
  constructor() {
    this.db = null;
    this.initialized = false;
    this._channelCache = new Map();
    this._myCommunitiesCache = null;
    this._myCommunitiesInflight = new Map();
    this._communityCache = cacheManager.namespace('community', 60 * 1000);
    this._communityListCache = cacheManager.namespace('community_list', 45 * 1000);
  }

  clearCache() {
    this._channelCache.clear();
    this._myCommunitiesCache = null;
    this._myCommunitiesInflight.clear();
    this._communityCache.clear();
    this._communityListCache.clear();
  }

  _communityKey(communityId, viewerId) {
    return `${viewerId || 'anon'}_${communityId}`;
  }

  _invalidateCommunity(communityId, viewerId = null) {
    if (communityId) {
      this._communityCache.invalidatePattern(`*_${communityId}`);
      if (viewerId) removeWarmCommunity(viewerId, communityId);
    }
    this._communityListCache.clear();
    if (viewerId) removeWarmCommunities(viewerId);
  }

  async initialize() {
    if (this.initialized) return;
    this.db = await getFirestoreInstance();
    this.initialized = true;
  }

  async createCommunity(userId, data) {
    await this.initialize();
    // Creation writes the members map (privilege data) and the derived
    // counters, so it is server-authoritative.
    const community = await callFunction(FUNCTIONS.CREATE_COMMUNITY, {
      id: data?.id,
      name: data?.name,
      description: data?.description,
      rules: data?.rules,
      avatar: data?.avatar,
      cover: data?.cover,
      privacy: data?.privacy,
      tags: Array.isArray(data?.tags) ? data.tags : [],
      // The wizard's moderation choices and settings must reach the callable;
      // dropping them here made every community start with approval/slow mode
      // off and no tags regardless of what the creator selected.
      settings: data?.settings && typeof data.settings === 'object' ? data.settings : undefined,
      moderation: data?.moderation && typeof data.moderation === 'object' ? data.moderation : undefined,
      joinApproval: data?.settings?.joinApproval ?? data?.joinApproval,
      inviteOnly: data?.settings?.inviteOnly ?? data?.inviteOnly,
      discoveryEnabled: data?.settings?.discoveryEnabled ?? data?.discoveryEnabled,
    });
    this._myCommunitiesCache = null;
    this._invalidateCommunity(community?.id, userId);
    return community;
  }

  async getCommunity(communityId, options = {}) {
    if (!communityId) return null;
    const viewerId = options.viewerId || null;
    const forceRefresh = options.forceRefresh === true;
    const cacheKey = this._communityKey(communityId, viewerId);

    if (!forceRefresh) {
      const cached = this._communityCache.get(cacheKey);
      if (cached) {
        const ownerId = cached.createdBy || cached.ownerId;
        if (viewerId && ownerId && ownerId !== viewerId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(ownerId)) {
            this._communityCache.delete(cacheKey);
            removeWarmCommunity(viewerId, communityId);
            return null;
          }
        }
        return cached;
      }
      const warm = readWarmCommunity(viewerId, communityId);
      if (warm) {
        const ownerId = warm.createdBy || warm.ownerId;
        if (viewerId && ownerId && ownerId !== viewerId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(ownerId)) {
            removeWarmCommunity(viewerId, communityId);
            return null;
          }
        }
        // Paint the cached community immediately, then refresh silently so the
        // member map/permissions still converge on the server document.
        this._communityCache.set(cacheKey, warm, 60 * 1000);
        this._refreshCommunity(communityId, viewerId).catch((err) => {
          logger.debug('[Community] background refresh skipped', { communityId, error: err?.message });
        });
        return warm;
      }
    }

    return this._refreshCommunity(communityId, viewerId);
  }

  async _refreshCommunity(communityId, viewerId = null) {
    await this.initialize();
    const snap = await getDoc(doc(this.db, 'communities', communityId));

    if (!snap.exists() || snap.data().isDeleted) {
      this._communityCache.delete(this._communityKey(communityId, viewerId));
      removeWarmCommunity(viewerId, communityId);
      return null;
    }

    const community = { id: snap.id, ...snap.data() };
    if (viewerId) {
      const ownerId = community.createdBy || community.ownerId;
      const hidden = await this._getHiddenAuthors(viewerId);
      if (ownerId && ownerId !== viewerId && hidden.has(ownerId)) {
        this._communityCache.delete(this._communityKey(communityId, viewerId));
        removeWarmCommunity(viewerId, communityId);
        return null;
      }
    }
    this._communityCache.set(this._communityKey(communityId, viewerId), community, 60 * 1000);
    writeWarmCommunity(viewerId, communityId, community);
    return community;
  }

  async updateCommunity(communityId, data, _userId) {
    await this.initialize();
    // The community document is server-write-only; the callable re-checks the
    // caller's role from the members map.
    await callFunction(FUNCTIONS.UPDATE_COMMUNITY_SETTINGS, { communityId, updates: data || {} });
    this._myCommunitiesCache = null;
    this._invalidateCommunity(communityId, _userId);
    return true;
  }

  async deleteCommunity(communityId, _userId) {
    await this.initialize();
    await callFunction(FUNCTIONS.DELETE_COMMUNITY, { communityId });
    this._myCommunitiesCache = null;
    this._invalidateCommunity(communityId, _userId);
    return true;
  }

  async listCommunities(options = {}) {
    await this.initialize();
    
    const {
      page = 1,
      sortBy = 'popular',
      filter = 'all',
      searchQuery = '',
      startAfterId = null,
      viewerId = null,
      forceRefresh = false,
    } = options;

    const listScope = `dir_${sortBy}_${filter || 'all'}_${String(searchQuery || '').toLowerCase().slice(0, 60)}_p${page}`;
    const listCacheKey = `${viewerId || 'anon'}_${listScope}`;
    if (!forceRefresh && page === 1 && !startAfterId) {
      const cached = this._communityListCache.get(listCacheKey);
      if (cached) return cached;
      const warm = readWarmCommunities(viewerId, listScope);
      if (warm) {
        this._communityListCache.set(listCacheKey, warm, 45 * 1000);
        return warm;
      }
    }

    let q = collection(this.db, 'communities');
    const baseConstraints = [
      where('isDeleted', '==', false),
      where('discoveryEnabled', '==', true)
    ];

    // Secret communities are members-only (see firestore.rules). A directory
    // query may not *potentially* return one, so every public-facing list must
    // constrain privacy to the non-secret set — otherwise the rules deny the
    // whole list (all-or-nothing). The "secret" filter therefore has nothing to
    // return to a non-member and is handled as an empty page.
    if (!filter || filter === 'all') {
      baseConstraints.push(where('privacy', 'in', ['public', 'private']));
    } else if (filter === 'secret') {
      return { communities: [], hasMore: false, page, nextCursor: null };
    } else {
      baseConstraints.push(where('privacy', '==', filter));
    }

    const orderConstraints = [];
    if (sortBy === 'popular') {
      orderConstraints.push(orderBy('stats.memberCount', 'desc'));
    } else if (sortBy === 'newest') {
      orderConstraints.push(orderBy('createdAt', 'desc'));
    } else if (sortBy === 'active') {
      orderConstraints.push(orderBy('stats.activityScore', 'desc'));
    }
    const constraints = [...baseConstraints, ...orderConstraints];
    const hintKey = `comm_list_${sortBy || 'default'}`;

    const sortCommunityDocs = (docs) => {
      const mapped = docs.map((d) => ({ doc: d, data: d.data() }));
      if (sortBy === 'popular') {
        mapped.sort((a, b) => (Number(b.data?.stats?.memberCount) || 0) - (Number(a.data?.stats?.memberCount) || 0));
      } else if (sortBy === 'active') {
        mapped.sort((a, b) => (Number(b.data?.stats?.activityScore) || 0) - (Number(a.data?.stats?.activityScore) || 0));
      } else if (sortBy === 'newest') {
        mapped.sort((a, b) => {
          const ta = a.data?.createdAt?.toMillis?.() ?? new Date(a.data?.createdAt || 0).getTime();
          const tb = b.data?.createdAt?.toMillis?.() ?? new Date(b.data?.createdAt || 0).getTime();
          return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
        });
      }
      return mapped.map((m) => m.doc);
    };

    const lowerQuery = searchQuery ? String(searchQuery).toLowerCase() : '';
    const maxPages = lowerQuery ? COMMUNITIES_SEARCH_MAX_PAGES : 1;
    const hiddenAuthors = viewerId ? await this._getHiddenAuthors(viewerId) : new Set();
    const communities = [];
    let lastScanned = null;
    let exhausted = false;

    if (hasSparkIndexHint(hintKey) && orderConstraints.length > 0) {
      const fallbackCap = Math.min(MAX_COMMUNITY_READ, Math.max(COMMUNITIES_PER_PAGE * 3, page * COMMUNITIES_PER_PAGE));
      const snap = await getDocs(query(q, ...baseConstraints, limit(fallbackCap)));
      const sortedDocs = sortCommunityDocs(snap.docs);
      const startIndex = startAfterId
        ? Math.max(0, sortedDocs.findIndex((d) => d.id === startAfterId) + 1)
        : Math.max(0, (page - 1) * COMMUNITIES_PER_PAGE);
      for (let i = startIndex; i < sortedDocs.length; i += 1) {
        const docSnap = sortedDocs[i];
        const data = docSnap.data();
        const ownerId = data.createdBy || data.ownerId;
        if (ownerId && ownerId !== viewerId && hiddenAuthors.has(ownerId)) continue;
        if (lowerQuery) {
          const name = String(data.name || '').toLowerCase();
          const description = String(data.description || '').toLowerCase();
          if (!name.includes(lowerQuery) && !description.includes(lowerQuery)) continue;
        }
        communities.push({ id: docSnap.id, ...data });
        lastScanned = docSnap;
        if (communities.length >= COMMUNITIES_PER_PAGE) break;
      }
      exhausted = !lastScanned || sortedDocs.indexOf(lastScanned) >= sortedDocs.length - 1;
    } else {
      let cursorSnap = null;
      if (startAfterId) {
        const snap = await getDoc(doc(this.db, 'communities', startAfterId));
        if (snap.exists()) cursorSnap = snap;
      } else if (page > 1) {
        try {
          const offsetSnap = await getDocs(query(q, ...constraints, limit((page - 1) * COMMUNITIES_PER_PAGE)));
          if (offsetSnap.docs.length) cursorSnap = offsetSnap.docs[offsetSnap.docs.length - 1];
        } catch (err) {
          if (isMissingIndexError(err) && orderConstraints.length > 0) {
            markSparkIndexMissing(hintKey);
          } else {
            throw err;
          }
        }
      }

      if (hasSparkIndexHint(hintKey) && orderConstraints.length > 0) {
        const fallbackCap = Math.min(MAX_COMMUNITY_READ, Math.max(COMMUNITIES_PER_PAGE * 3, page * COMMUNITIES_PER_PAGE));
        const snap = await getDocs(query(q, ...baseConstraints, limit(fallbackCap)));
        const sortedDocs = sortCommunityDocs(snap.docs);
        const startIndex = startAfterId
          ? Math.max(0, sortedDocs.findIndex((d) => d.id === startAfterId) + 1)
          : Math.max(0, (page - 1) * COMMUNITIES_PER_PAGE);
        for (let i = startIndex; i < sortedDocs.length; i += 1) {
          const docSnap = sortedDocs[i];
          const data = docSnap.data();
          const ownerId = data.createdBy || data.ownerId;
          if (ownerId && ownerId !== viewerId && hiddenAuthors.has(ownerId)) continue;
          if (lowerQuery) {
            const name = String(data.name || '').toLowerCase();
            const description = String(data.description || '').toLowerCase();
            if (!name.includes(lowerQuery) && !description.includes(lowerQuery)) continue;
          }
          communities.push({ id: docSnap.id, ...data });
          lastScanned = docSnap;
          if (communities.length >= COMMUNITIES_PER_PAGE) break;
        }
        exhausted = !lastScanned || sortedDocs.indexOf(lastScanned) >= sortedDocs.length - 1;
      } else {
        for (let scanned = 0; scanned < maxPages; scanned += 1) {
          const pageConstraints = [...constraints, limit(COMMUNITIES_PER_PAGE)];
          if (cursorSnap) pageConstraints.push(startAfter(cursorSnap));
          let querySnapshot;
          try {
            querySnapshot = await getDocs(query(q, ...pageConstraints));
          } catch (err) {
            if (isMissingIndexError(err) && orderConstraints.length > 0) {
              markSparkIndexMissing(hintKey);
              const fallbackCap = Math.min(MAX_COMMUNITY_READ, Math.max(COMMUNITIES_PER_PAGE * 3, page * COMMUNITIES_PER_PAGE));
              const fbSnap = await getDocs(query(q, ...baseConstraints, limit(fallbackCap)));
              const sortedDocs = sortCommunityDocs(fbSnap.docs);
              const startIndex = startAfterId
                ? Math.max(0, sortedDocs.findIndex((d) => d.id === startAfterId) + 1)
                : Math.max(0, (page - 1) * COMMUNITIES_PER_PAGE);
              for (let i = startIndex; i < sortedDocs.length; i += 1) {
                const docSnap = sortedDocs[i];
                const data = docSnap.data();
                const ownerId = data.createdBy || data.ownerId;
                if (ownerId && ownerId !== viewerId && hiddenAuthors.has(ownerId)) continue;
                if (lowerQuery) {
                  const name = String(data.name || '').toLowerCase();
                  const description = String(data.description || '').toLowerCase();
                  if (!name.includes(lowerQuery) && !description.includes(lowerQuery)) continue;
                }
                communities.push({ id: docSnap.id, ...data });
                lastScanned = docSnap;
                if (communities.length >= COMMUNITIES_PER_PAGE) break;
              }
              exhausted = !lastScanned || sortedDocs.indexOf(lastScanned) >= sortedDocs.length - 1;
              break;
            }
            throw err;
          }
          const docs = querySnapshot.docs;
          if (!docs.length) { exhausted = true; break; }
          for (const docSnap of docs) {
            const data = docSnap.data();
            const ownerId = data.createdBy || data.ownerId;
            if (ownerId && ownerId !== viewerId && hiddenAuthors.has(ownerId)) continue;
            if (lowerQuery) {
              const name = String(data.name || '').toLowerCase();
              const description = String(data.description || '').toLowerCase();
              if (!name.includes(lowerQuery) && !description.includes(lowerQuery)) continue;
            }
            communities.push({ id: docSnap.id, ...data });
            if (!lowerQuery && communities.length >= COMMUNITIES_PER_PAGE) break;
          }
          lastScanned = docs[docs.length - 1];
          if (docs.length < COMMUNITIES_PER_PAGE) { exhausted = true; break; }
          cursorSnap = lastScanned;
          if (communities.length >= COMMUNITIES_PER_PAGE) break;
        }
      }
    }

    const hasMore = !exhausted && Boolean(lastScanned);
    const result = {
      communities,
      hasMore,
      page,
      nextCursor: hasMore ? lastScanned.id : null
    };
    if (page === 1 && !startAfterId) {
      this._communityListCache.set(listCacheKey, result, 45 * 1000);
      writeWarmCommunities(viewerId, listScope, result);
    }
    return result;
  }

  async searchCommunities(searchQuery, limitNum = 10, viewerId = null) {
    await this.initialize();
    limitNum = Math.min(50, Math.max(1, Number(limitNum) || 10));
    const resolvedViewerId = viewerId || this.auth?.currentUser?.uid || null;
    const hiddenAuthors = resolvedViewerId ? await this._getHiddenAuthors(resolvedViewerId) : new Set();
    const fetchCap = Math.min(MAX_COMMUNITY_READ, Math.max(limitNum * 3, 40));
    let snapshot;
    if (hasSparkIndexHint('comm_search_pop')) {
      snapshot = await getDocs(query(
        collection(this.db, 'communities'),
        where('isDeleted', '==', false),
        where('discoveryEnabled', '==', true),
        where('privacy', 'in', ['public', 'private']),
        limit(fetchCap)
      ));
    } else {
      try {
        snapshot = await getDocs(query(
          collection(this.db, 'communities'),
          where('isDeleted', '==', false),
          where('discoveryEnabled', '==', true),
          where('privacy', 'in', ['public', 'private']),
          orderBy('stats.memberCount', 'desc'),
          limit(limitNum * 2)
        ));
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        markSparkIndexMissing('comm_search_pop');
        snapshot = await getDocs(query(
          collection(this.db, 'communities'),
          where('isDeleted', '==', false),
          where('discoveryEnabled', '==', true),
          where('privacy', 'in', ['public', 'private']),
          limit(fetchCap)
        ));
      }
    }
    const lowerQuery = String(searchQuery || '').toLowerCase();

    return snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter((c) => {
        const ownerId = c.createdBy || c.ownerId;
        return !ownerId || ownerId === resolvedViewerId || !hiddenAuthors.has(ownerId);
      })
      .sort((a, b) => (Number(b.stats?.memberCount) || 0) - (Number(a.stats?.memberCount) || 0))
      .filter(c =>
        String(c.name || '').toLowerCase().includes(lowerQuery) ||
        String(c.description || '').toLowerCase().includes(lowerQuery)
      )
      .slice(0, limitNum);
  }

  async joinCommunity(communityId, _userId) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.JOIN_COMMUNITY, { communityId });
    this._myCommunitiesCache = null;
    this._invalidateCommunity(communityId, _userId);
    return { success: true, requiresApproval: result?.requiresApproval === true };
  }

  async leaveCommunity(communityId, userId) {
    await this.initialize();
    // `userId` is the member being removed. The server compares it against the
    // authenticated caller: equal means a self-leave, different means a kick
    // (which requires owner/admin, re-checked server-side).
    await callFunction(FUNCTIONS.LEAVE_COMMUNITY, { communityId, targetUserId: userId });
    this._myCommunitiesCache = null;
    this._invalidateCommunity(communityId, userId);
    return true;
  }

  async requestToJoin(communityId, _userId) {
    await this.initialize();
    await callFunction(FUNCTIONS.REQUEST_TO_JOIN, { communityId });
    this._invalidateCommunity(communityId, _userId);
    return true;
  }

  async approveJoinRequest(communityId, requesterId, _approverId) {
    await this.initialize();
    await callFunction(FUNCTIONS.APPROVE_JOIN_REQUEST, { communityId, requesterId });
    this._invalidateCommunity(communityId, _approverId);
    return true;
  }

  async rejectJoinRequest(communityId, requesterId, _rejecterId) {
    await this.initialize();
    await callFunction(FUNCTIONS.REJECT_JOIN_REQUEST, { communityId, requesterId });
    this._invalidateCommunity(communityId, _rejecterId);
    return true;
  }

  async assignRole(communityId, targetUserId, role, _adminUserId) {
    await this.initialize();
    await callFunction(FUNCTIONS.ASSIGN_COMMUNITY_ROLE, { communityId, targetUserId, role });
    this._invalidateCommunity(communityId, _adminUserId);
    return true;
  }

  async updateMemberPermissions(communityId, targetUserId, permissions, _adminUserId) {
    await this.initialize();
    await callFunction(FUNCTIONS.UPDATE_MEMBER_PERMISSIONS, { communityId, targetUserId, permissions });
    this._invalidateCommunity(communityId, _adminUserId);
    return true;
  }

  async updateCommunitySettings(communityId, adminUserId, data) {
    await this.initialize();
    await callFunction(FUNCTIONS.UPDATE_COMMUNITY_SETTINGS, { communityId, updates: data || {} });
    this._invalidateCommunity(communityId, adminUserId);
    return true;
  }

  async getUserCommunities(userId, { forceRefresh = false } = {}) {
    await this.initialize();
    const cacheKey = userId || '__self__';
    if (
      !forceRefresh &&
      this._myCommunitiesCache &&
      this._myCommunitiesCache.key === cacheKey &&
      Date.now() - this._myCommunitiesCache.timestamp < MY_COMMUNITIES_CACHE_TTL_MS
    ) {
      return this._myCommunitiesCache.communities;
    }
    const existing = !forceRefresh ? this._myCommunitiesInflight.get(cacheKey) : null;
    if (existing) return existing;

    // Membership lives in a map field, so this is resolved server-side rather
    // than with a dynamic field-path query the rules cannot express.
    const req = (async () => {
      try {
        const result = await callFunction(FUNCTIONS.GET_MY_COMMUNITIES, {});
        const communities = Array.isArray(result?.communities) ? result.communities : [];
        this._myCommunitiesCache = { key: cacheKey, communities, timestamp: Date.now() };
        return communities;
      } finally {
        if (this._myCommunitiesInflight.get(cacheKey) === req) {
          this._myCommunitiesInflight.delete(cacheKey);
        }
      }
    })();
    this._myCommunitiesInflight.set(cacheKey, req);
    return req;
  }

  async getSharedCommunities(viewerId, targetUserId, { limit: maxCount = 10 } = {}) {
    if (!viewerId || !targetUserId || viewerId === targetUserId) return [];
    const mine = await this.getUserCommunities(viewerId);
    const cap = Math.max(1, Math.min(Number(maxCount) || 10, 50));
    const shared = [];
    for (const c of mine) {
      if (!c || c.isDeleted === true || c.privacy === 'secret') continue;
      if (c.members && Object.prototype.hasOwnProperty.call(c.members, targetUserId)) {
        shared.push(c);
        if (shared.length >= cap) break;
      }
    }
    return shared;
  }

  async getUserManagedCommunities(userId) {
    await this.initialize();
    
    const q = query(
      collection(this.db, 'communities'),
      where(`members.${userId}.role`, 'in', ['owner', 'admin', 'moderator']),
      where('isDeleted', '==', false),
      limit(MAX_COMMUNITY_READ)
    );

    const snapshot = await getDocs(q);
    return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  }

  async banUser(communityId, targetUserId, moderatorId, reason = '') {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'ban', targetUserId, reason });
    return true;
  }

  async unbanUser(communityId, targetUserId, _moderatorId) {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'unban', targetUserId });
    return true;
  }

  async enableSlowMode(communityId, delay, _moderatorId) {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'slow_mode', delay });
    return true;
  }

  async disableSlowMode(communityId, _moderatorId) {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'slow_mode_off' });
    return true;
  }

  async enableContentApproval(communityId, _moderatorId) {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'content_approval_on' });
    return true;
  }

  async disableContentApproval(communityId, _moderatorId) {
    await this.initialize();
    await callFunction(FUNCTIONS.COMMUNITY_MODERATE, { communityId, action: 'content_approval_off' });
    return true;
  }

  async addSpace(communityId, space, _userId) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.ADD_COMMUNITY_SPACE, { communityId, space });
    return result?.space;
  }

  async removeSpace(communityId, spaceId, _userId) {
    await this.initialize();
    await callFunction(FUNCTIONS.REMOVE_COMMUNITY_SPACE, { communityId, spaceId });
    return true;
  }

  async createCommunityPost(communityId, userId, postData) {
    await this.initialize();
    // The post is written server-side: membership and the content-approval
    // status are decided there, and the community's postCount/activityScore
    // live on the now server-only community document.
    const result = await callFunction(FUNCTIONS.CREATE_COMMUNITY_POST, {
      communityId,
      post: postData || {},
    });
    this._invalidateCommunity(communityId, userId);
    return result?.post;
  }

  async getPendingCommunityPosts(communityId) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.GET_PENDING_COMMUNITY_POSTS, { communityId });
    return Array.isArray(result?.posts) ? result.posts : [];
  }

  async moderateCommunityPost(communityId, postId, action, userId = null) {
    await this.initialize();
    const result = await callFunction(FUNCTIONS.MODERATE_COMMUNITY_POST, {
      communityId,
      postId,
      action,
    });
    this._invalidateCommunity(communityId, userId);
    return result;
  }

  /**
   * Authors whose community posts must not surface for the viewer: blocked,
   * blocked-by and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds the list rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async getCommunityPostsPage(communityId, options = {}) {
    await this.initialize();

    const {
      sortBy = 'recent',
      viewerId = null,
      status = 'published',
      cursorId = null,
      pageSize = COMMUNITIES_PER_PAGE,
    } = options;
    const hiddenAuthors = await this._getHiddenAuthors(viewerId);
    
    // The list rule proves a community feed only via
    // `communityId == X` + `visibility == 'community'` + `status == 'published'`
    // + `isDeleted == false`, and only when X is public or the viewer is a
    // member. 'all' cannot be expressed to the rule, so it resolves to the
    // published feed; a non-published status query is denied by the rule.
    const communityPostsConstraints = [
      where('communityId', '==', communityId),
      where('visibility', '==', 'community'),
      where('isDeleted', '==', false),
      where('status', '==', status === 'all' ? 'published' : status),
    ];
    const hintKey = `comm_posts_${sortBy || 'recent'}`;
    let docs = [];
    let usedUnorderedFallback = false;

    if (hasSparkIndexHint(hintKey) && (sortBy === 'recent' || sortBy === 'popular')) {
      usedUnorderedFallback = true;
      const fallbackSnap = await getDocs(query(collection(this.db, 'posts'), ...communityPostsConstraints, limit(Math.max(pageSize * 3, 40))));
      docs = fallbackSnap.docs;
    } else {
      let postsQuery = query(collection(this.db, 'posts'), ...communityPostsConstraints);
      if (sortBy === 'recent') {
        postsQuery = query(postsQuery, orderBy('createdAt', 'desc'));
      } else if (sortBy === 'popular') {
        postsQuery = query(postsQuery, orderBy('stats.likes', 'desc'));
      }

      if (cursorId) {
        const cursorSnap = await getDoc(doc(this.db, 'posts', cursorId));
        if (cursorSnap.exists()) postsQuery = query(postsQuery, startAfter(cursorSnap));
      }
      postsQuery = query(postsQuery, limit(pageSize));
      try {
        const snapshot = await getDocs(postsQuery);
        docs = snapshot.docs;
      } catch (err) {
        if (!isMissingIndexError(err) || (sortBy !== 'recent' && sortBy !== 'popular')) throw err;
        markSparkIndexMissing(hintKey);
        usedUnorderedFallback = true;
        const fallbackSnap = await getDocs(query(collection(this.db, 'posts'), ...communityPostsConstraints, limit(Math.max(pageSize * 3, 40))));
        docs = fallbackSnap.docs;
      }
    }

    if (usedUnorderedFallback) {
      if (sortBy === 'popular') {
        docs = [...docs].sort((a, b) => (Number(b.data()?.stats?.likes) || 0) - (Number(a.data()?.stats?.likes) || 0));
      } else {
        docs = sortDocsByTimestampDesc(docs);
      }
      if (cursorId) {
        const idx = docs.findIndex((d) => d.id === cursorId);
        docs = idx >= 0 ? docs.slice(idx + 1, idx + 1 + pageSize) : docs.slice(0, pageSize);
      } else {
        docs = docs.slice(0, pageSize);
      }
    }

    const posts = docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(p => !hiddenAuthors.has(p.authorId || p.userId));
    await countersManager.applyAll({
      items: posts,
      collection: 'posts',
      fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue', 'views'],
      scope: 'stats',
      maxSyncItems: 8,
      skipDeferred: true,
    });
    return {
      posts,
      // `hasMore` comes from the raw page, not the post-filter length: a hidden
      // author can empty a page while older posts remain.
      hasMore: docs.length === pageSize,
      nextCursor: docs.length ? docs[docs.length - 1].id : null,
    };
  }

  async getCommunityPosts(communityId, options = {}) {
    const page = await this.getCommunityPostsPage(communityId, options);
    return page.posts;
  }

  // Moderation actions are audited server-side by the community callables
  // (functions/communities.js -> writeAudit -> moderation_logs). There is no
  // client-writable audit path; moderation_logs is server-write-only.
  async logModerationAction(communityId, moderatorId, action, _targetUserId = null, _reason = '') {
    return { success: false, reason: 'server_authoritative' };
  }

  async getCommunityStats(communityId) {
    await this.initialize();
    
    // The warm snapshot intentionally omits the member map (it is compacted
    // before write), so counting `members` off a cached copy reports 0 active
    // members. Stats need the authoritative document.
    const community = await this.getCommunity(communityId, { forceRefresh: true });
    if (!community) throw new Error('Community not found');

    const statsBaseConstraints = [
      where('communityId', '==', communityId),
      // The list rule proves a community feed only with this visibility; a
      // query that omits it can return a public post and is denied wholesale.
      where('visibility', '==', 'community'),
      where('isDeleted', '==', false),
      where('status', '==', 'published'),
    ];
    let postsSnapshot;
    if (hasSparkIndexHint('comm_stats_posts')) {
      postsSnapshot = await getDocs(query(collection(this.db, 'posts'), ...statsBaseConstraints, limit(20)));
    } else {
      try {
        postsSnapshot = await getDocs(query(
          collection(this.db, 'posts'),
          ...statsBaseConstraints,
          orderBy('createdAt', 'desc'),
          limit(7)
        ));
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        markSparkIndexMissing('comm_stats_posts');
        postsSnapshot = await getDocs(query(collection(this.db, 'posts'), ...statsBaseConstraints, limit(20)));
      }
    }
    const orderedDocs = sortDocsByTimestampDesc(postsSnapshot.docs).slice(0, 7);
    // `stats.*` on a post are seeded and mirrored later; the live values are
    // the sharded counters. Summing the raw fields reported 0 engagement for
    // posts that had real likes/comments until the mirror job ran.
    const recentPosts = orderedDocs.map((postDoc) => ({ id: postDoc.id, ...postDoc.data() }));
    await countersManager.applyAll({
      items: recentPosts,
      collection: 'posts',
      fields: ['likes', 'comments', 'saves', 'shares', 'gifts', 'giftValue'],
      scope: 'stats',
      maxSyncItems: 7,
      skipDeferred: true,
    });

    // Weighted engagement over the recent posts. A post whose `stats` block was
    // never written contributes an UNKNOWN count, so the whole weighted total
    // becomes unknown (null) rather than a measured-looking 0 that understated
    // the community's real engagement.
    let engagementComplete = true;
    const addWeighted = (raw, weight) => {
      const n = unknownNumber(raw);
      if (n === null) { engagementComplete = false; return 0; }
      return n * weight;
    };
    let totalEngagement = 0;
    recentPosts.forEach((post) => {
      const stats = post.stats || {};
      totalEngagement += addWeighted(stats.likes, 1)
        + addWeighted(stats.comments, 2)
        + addWeighted(stats.shares, 3);
    });
    if (!engagementComplete) totalEngagement = null;

    return {
      // Counters the community doc never wrote are unknown, not a fabricated 0.
      memberCount: unknownNumber(community.stats?.memberCount),
      postCount: unknownNumber(community.stats?.postCount),
      eventCount: unknownNumber(community.stats?.eventCount),
      activityScore: unknownNumber(community.stats?.activityScore),
      recentPosts: postsSnapshot.size,
      weeklyEngagement: totalEngagement,
      activeMembers: Object.keys(community.members || {}).length
    };
  }

  /**
   * Rank a candidate pool, then cap how many communities one owner or category
   * can occupy. A single prolific owner otherwise fills every recommendation
   * slot and the surface stops being discovery.
   */
  _rankRecommendedCommunities(candidates, limitNum) {
    const ranked = [...candidates].sort((a, b) => {
      const memberDelta = (Number(b.stats?.memberCount) || 0) - (Number(a.stats?.memberCount) || 0);
      if (memberDelta !== 0) return memberDelta;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    const selected = [];
    const ownerCounts = new Map();
    const categoryCounts = new Map();
    for (const community of ranked) {
      const owner = community.createdBy || community.ownerId || community.id;
      const category = String(community.category || 'general').toLowerCase();
      if ((ownerCounts.get(owner) || 0) >= 2) continue;
      if ((categoryCounts.get(category) || 0) >= 2) continue;
      selected.push(community);
      ownerCounts.set(owner, (ownerCounts.get(owner) || 0) + 1);
      categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
      if (selected.length >= limitNum) return selected;
    }
    // A sparse pool must still fill the surface; diversity is a preference,
    // not a reason to show an empty rail.
    for (const community of ranked) {
      if (selected.some((entry) => entry.id === community.id)) continue;
      selected.push(community);
      if (selected.length >= limitNum) break;
    }
    return selected;
  }

  /**
   * Generates a recommended communities list for users (v8.0)
   */
  async getRecommendedCommunities(userId, limitNum = 5) {
    await this.initialize();
    limitNum = Math.min(50, Math.max(1, Number(limitNum) || 5));
    const candidateLimit = Math.min(60, Math.max(limitNum * 6, 30));
    const recBase = [
      where('isDeleted', '==', false),
      where('discoveryEnabled', '==', true),
      where('privacy', 'in', ['public', 'private']),
    ];
    let snapshot;
    if (hasSparkIndexHint('comm_rec_pop')) {
      snapshot = await getDocs(query(collection(this.db, 'communities'), ...recBase, limit(candidateLimit)));
    } else {
      try {
        snapshot = await getDocs(query(
          collection(this.db, 'communities'),
          ...recBase,
          orderBy('stats.memberCount', 'desc'),
          limit(candidateLimit)
        ));
      } catch (err) {
        if (!isMissingIndexError(err)) throw err;
        markSparkIndexMissing('comm_rec_pop');
        snapshot = await getDocs(query(collection(this.db, 'communities'), ...recBase, limit(candidateLimit)));
      }
    }
    const hidden = await this._getHiddenAuthors(userId);
    const eligible = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(c => !c.members?.[userId] && !hidden.has(c.createdBy || c.ownerId));
    return this._rankRecommendedCommunities(eligible, limitNum);
  }

  async getCommunityChannels(communityId, { forceRefresh = false } = {}) {
    await this.initialize();
    if (!communityId) return [];
    const cached = this._channelCache.get(communityId);
    if (!forceRefresh && cached && Date.now() - cached.at < 30_000) {
      return cached.channels;
    }
    const res = await callFunction(FUNCTIONS.GET_COMMUNITY_CHANNELS, { communityId });
    const channels = Array.isArray(res?.channels) ? res.channels : [];
    this._channelCache.set(communityId, { channels, at: Date.now() });
    return channels;
  }

  async createCommunityChannel(communityId, payload) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.CREATE_COMMUNITY_CHANNEL, { communityId, ...(payload || {}) });
    this._channelCache.delete(communityId);
    this._invalidateCommunity(communityId);
    if (!res?.channel) throw new Error('The channel was not created.');
    return res.channel;
  }

  async updateCommunityChannel(communityId, channelId, updates) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.UPDATE_COMMUNITY_CHANNEL, { communityId, channelId, ...(updates || {}) });
    this._channelCache.delete(communityId);
    this._invalidateCommunity(communityId);
    return res;
  }

  async deleteCommunityChannel(communityId, channelId) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.DELETE_COMMUNITY_CHANNEL, { communityId, channelId });
    this._channelCache.delete(communityId);
    this._invalidateCommunity(communityId);
    return res;
  }

  async getChannelMessages(communityId, channelId, options = {}) {
    await this.initialize();
    const pageSize = Math.min(100, Math.max(1, Number(options.limit) || 40));
    const res = await callFunction(FUNCTIONS.GET_CHANNEL_MESSAGES, {
      communityId,
      channelId,
      limit: pageSize,
      beforeId: options.beforeId || null,
    });
    return {
      messages: Array.isArray(res?.messages) ? res.messages : [],
      hasMore: Boolean(res?.hasMore),
    };
  }

  /**
   * Live tail for one channel. Read-only (the rules deny client writes) and
   * bounded to the newest page, so a member sees new messages without
   * re-opening the channel. Caller owns the returned unsubscribe.
   */
  async subscribeToChannelMessages(communityId, channelId, { limit: pageSize = 40, onChange, onError } = {}) {
    await this.initialize();
    if (!communityId || !channelId) return () => {};
    const bounded = Math.min(100, Math.max(1, Number(pageSize) || 40));
    const messagesRef = collection(this.db, 'communities', communityId, 'channels', channelId, 'messages');
    const liveQuery = query(messagesRef, orderBy('createdAt', 'desc'), limit(bounded));
    let generation = 0;
    return onSnapshot(
      liveQuery,
      async (snap) => {
        const gen = ++generation;
        // Deleted documents are forwarded as markers so the consumer can drop
        // a bubble that was already rendered (a filter here would hide the
        // removal signal and leave the moderated message on screen). Hidden
        // authors are filtered here too: the history callable applies the same
        // set, and a realtime update must not re-introduce a blocked/muted
        // author's message.
        const rawMessages = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .reverse();
        let hidden = new Set();
        try {
          const viewerId = typeof window !== 'undefined'
            ? window._arvdoul_auth?.currentUser?.uid || null
            : null;
          if (viewerId) {
            const { getSocialGraphService } = await import('./socialGraphService.js');
            hidden = await getSocialGraphService().getHiddenAuthorIds(viewerId);
          }
        } catch (error) {
          logger.warn('Channel subscription hidden-author lookup failed; withholding update', {
            communityId,
            channelId,
            error: error?.message,
          });
          onError?.(error);
          return;
        }
        if (gen !== generation) return;
        onChange?.(rawMessages.filter((m) => !m.senderId || !hidden.has(m.senderId)));
      },
      (error) => {
        logger.warn('Channel message subscription failed', { communityId, channelId, error: error?.message });
        onError?.(error);
      }
    );
  }

  async sendChannelMessage(communityId, channelId, payload) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.SEND_CHANNEL_MESSAGE, {
      communityId,
      channelId,
      ...(typeof payload === 'string' ? { content: payload } : (payload || {})),
    });
    this._invalidateCommunity(communityId);
    if (!res?.message) throw new Error('Message was not sent.');
    return res.message;
  }

  async moderateChannelMessage(communityId, channelId, messageId, action) {
    await this.initialize();
    const res = await callFunction(FUNCTIONS.MODERATE_CHANNEL_MESSAGE, { communityId, channelId, messageId, action });
    this._invalidateCommunity(communityId);
    return res;
  }

  async getCommunityMuteState(userId, communityId) {
    await this.initialize();
    if (!userId || !communityId) return { communityMuted: false, mutedChannels: [] };
    try {
      const snap = await getDoc(doc(this.db, 'user_settings', userId));
      const mutes = snap.exists() ? snap.data()?.communityMutes || {} : {};
      const entry = mutes[communityId] || {};
      return {
        communityMuted: Boolean(entry.muted),
        mutedChannels: Array.isArray(entry.mutedChannels) ? entry.mutedChannels : [],
      };
    } catch (err) {
      // A failed read must not look like "no mutes": toggling from that default
      // would overwrite the channel-level mute list with an empty array.
      logger.warn('[Community] mute state read failed', { userId, communityId, error: err?.message });
      throw err;
    }
  }

  async getPendingJoinRequests(communityId, { limit: pageSize = 100 } = {}) {
    await this.initialize();
    if (!communityId) return [];
    const ref = collection(this.db, 'communities', communityId, 'join_requests');
    const bounded = Math.min(200, Math.max(1, Number(pageSize) || 100));
    const snap = await getDocs(query(ref, orderBy('requestedAt', 'desc'), limit(bounded)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async toggleMuteCommunity(userId, communityId, muted) {
    await this.initialize();
    if (!userId || !communityId) return { communityMuted: false };
    // `merge: true` merges top-level keys only, so writing the community entry
    // wholesale dropped the channel-level mutes stored beside `muted`.
    const current = await this.getCommunityMuteState(userId, communityId);
    await setDoc(
      doc(this.db, 'user_settings', userId),
      { communityMutes: { [communityId]: { muted: Boolean(muted), mutedChannels: current.mutedChannels } } },
      { merge: true }
    );
    return { communityMuted: Boolean(muted) };
  }

  async toggleMuteChannel(userId, communityId, channelId, muted) {
    await this.initialize();
    if (!userId || !communityId || !channelId) return { mutedChannels: [] };
    const state = await this.getCommunityMuteState(userId, communityId);
    const set = new Set(state.mutedChannels);
    if (muted) set.add(channelId);
    else set.delete(channelId);
    const mutedChannels = Array.from(set);
    await setDoc(
      doc(this.db, 'user_settings', userId),
      { communityMutes: { [communityId]: { muted: state.communityMuted, mutedChannels } } },
      { merge: true }
    );
    return { mutedChannels };
  }

  async reportCommunity(communityId, reason, details = '') {
    await this.initialize();
    return callFunction(FUNCTIONS.REPORT_COMMUNITY, { targetId: communityId, reason, details });
  }

  async reportChannel(communityId, channelId, reason, details = '') {
    await this.initialize();
    return callFunction(FUNCTIONS.REPORT_CHANNEL, { targetId: `${communityId}_${channelId}`, communityId, channelId, reason, details });
  }

  subscribeToCommunity(communityId, callback) {
    return onSnapshot(doc(this.db, 'communities', communityId), (docSnap) => {
      if (docSnap.exists()) {
        callback({ id: docSnap.id, ...docSnap.data() });
      }
    }, (err) => logger.warn('[communityService] subscription error', err));
  }

  subscribeToPendingRequests(communityId, callback) {
    const ref = collection(this.db, 'communities', communityId, 'join_requests');
    return onSnapshot(
      query(ref, orderBy('requestedAt', 'desc'), limit(100)),
      (snap) => callback(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => logger.warn('[communityService] join request subscription error', err)
    );
  }
}

let communityServiceInstance = null;

export function getCommunityService() {
  if (!communityServiceInstance) {
    communityServiceInstance = new CommunityService();
  }
  return communityServiceInstance;
}

export default getCommunityService;
