import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
// src/services/socialGraphService.js
//
// Canonical social-graph spine. Every system that needs "who is this to me"
// (profile, feed, stories, messaging permissions, notifications, analytics
// cohorts) resolves it here, so the graph is read one way.
//
// Scale contract (billion-user target):
//   * Single relationship  -> 6 bounded reads (follows x2 by id, blocks x2,
//     mute, restrict by actor-scoped `in`; empty result = no edge).
//   * Batch relationship   -> follow reads are `documentId() in` chunks (the
//     `follows` collection is world-readable); the safety edges
//     (blocks/mutes/restricts) are read with actor-equality + other-party `in`,
//     the shape their rules can prove (no N+1, no unbounded graph scan).
//   * List edges           -> bounded, index-backed, cursor-paged.
//   * List hydration       -> batched `users` reads chunked to 30 (never one
//     profile fetch per follower).
// Nothing in this module performs an unbounded `getDocs`.

import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { logger } from '../utils/Logger.js';
import { trackLoadSpan } from '../utils/devLoadDiagnostics.js';
import { countersManager } from '../utils/CountersManager.js';
import { getSafeAvatarUrl } from '../utils/avatarUtils.js';
import { resolveCapabilities, canReadPresence } from './profileCapabilityEngine.js';
import { projectProfileForViewer, pickDisplayName, pickHandle, resolveCount } from './profileReadModel.js';
import { unknownNumber } from '../lib/unknownNumber';
import {
  readWarmSafetyGraph,
  readWarmSafetyGraphWithMeta,
  writeWarmSafetyGraph,
  patchWarmSafetyGraph,
  invalidateWarmSafetyGraph,
  invalidateWarmRelationshipsForUser,
  patchWarmProfile,
  readWarmRelationship,
  writeWarmRelationship,
} from '../utils/localContentCache.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
} from '../utils/sparkIndexHints.js';

/** Relationship edge kinds returned per target. */
export const EDGE_FLAGS = Object.freeze({
  FOLLOWING: 'isFollowing',
  FOLLOWER: 'isFollower',
  MUTUAL: 'isMutualFriend',
  BLOCKING: 'isBlocking',
  BLOCKED_BY: 'isBlockedBy',
  MUTED: 'isMuted',
  RESTRICTED: 'isRestricted',
});

/** Collections backing each safety/relationship edge. */
/**
 * Actor-scoped read specs for the safety edges. Firestore rules are not
 * filters: a list query is authorised against the rule condition, and
 * `blocks`/`mutes`/`restricts` authorise on `resource.data.<actorField> ==
 * uid()`. A `documentId() in [...]` query cannot prove that condition, so the
 * read is denied and the whole batch silently degrades to "no relation" —
 * losing block/mute masking on every follower list. Constraining the actor
 * field with `==` (and the other party with `in`) is provable, so the read is
 * allowed. `follows` is world-readable, so its id-only read stays valid.
 */
const EDGE_ACTOR_SPECS = Object.freeze({
  follow: {
    out: { collection: 'follows', actorField: 'followerId', otherField: 'followingId' },
    in: { collection: 'follows', actorField: 'followingId', otherField: 'followerId' },
  },
  block: {
    out: { collection: 'blocks', actorField: 'blockerId', otherField: 'blockedId' },
    in: { collection: 'blocks', actorField: 'blockedId', otherField: 'blockerId' },
  },
  mute: { out: { collection: 'mutes', actorField: 'muterId', otherField: 'mutedId' } },
  restrict: { out: { collection: 'restricts', actorField: 'restricterId', otherField: 'restrictedId' } },
});

// Firestore caps an `in` filter at 30 values; every batch read chunks to this.
const IN_CHUNK = 30;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const EDGE_CACHE_TTL_MS = 90 * 1000;
const PRESENCE_NEGATIVE_CACHE_TTL_MS = 15 * 1000;
const LIST_CACHE_TTL_MS = 60 * 1000;
const FRIEND_COUNT_TTL_MS = 3 * 60 * 1000;
const RAW_PROFILE_CACHE_TTL_MS = 90 * 1000;
const MAX_RAW_PROFILE_CACHE = 400;
const MAX_HYDRATE_IDS = 100;
// Mutual-friend resolution pages the following list and keeps follow-backs;
// cap the scan so a user who follows thousands but is followed by few does not
// turn one call into an unbounded walk.
const MUTUAL_SCAN_PAGES = 5;

const LIST_SPECS = Object.freeze({
  followers: { collection: 'follows', field: 'followingId', order: 'followerId', pick: 'followerId' },
  following: { collection: 'follows', field: 'followerId', order: 'followingId', pick: 'followingId' },
  friends: { collection: 'follows', field: 'followerId', order: 'followingId', pick: 'followingId' },
  blocked: { collection: 'blocks', field: 'blockerId', order: 'blockedId', pick: 'blockedId' },
  // The reverse direction of a block: users who block `userId`. Read with an
  // actor-equality + single-order query (`blockedId == userId`), the shape the
  // blocks rule proves (`resource.data.blockedId == uid()`). A viewer who is
  // blocked by someone must not see their content in search/explore.
  blocked_by: { collection: 'blocks', field: 'blockedId', order: 'blockerId', pick: 'blockerId' },
  muted: { collection: 'mutes', field: 'muterId', order: 'mutedId', pick: 'mutedId' },
  restricted: { collection: 'restricts', field: 'restricterId', order: 'restrictedId', pick: 'restrictedId' },
});

// Edge kinds that are a viewer's own safety-management lists, not a social
// surface: a block/mute/restrict must stay visible in the list that manages it.
const SAFETY_EDGE_KINDS = new Set(['blocked', 'blocked_by', 'muted', 'restricted']);

function emptyEdge(uid = null, isOwner = false) {
  return {
    uid,
    isOwner,
    isFollowing: false,
    isFollower: false,
    isMutualFriend: false,
    isBlocking: false,
    isBlockedBy: false,
    isBlocked: false,
    isMuted: false,
    isRestricted: false,
    requestStatus: null,
  };
}

export { canReadPresence };

class SocialGraphService {
  constructor() {
    this.firestore = null;
    this.auth = null;
    this.initialized = false;
    this.edgeCache = new Map();
    this.followEdgeCache = new Map();
    this.blockCache = new Map();
    this.listCache = new Map();
    this.actorEdgeSetCache = new Map();
    this.rawProfileCache = new Map();
    this.presenceCache = new Map();
    this.inflight = new Map();
    this._actorFallbackSpecs = new Set();
    this._skipWarmAfterClear = false;
  }

  async initialize() {
    if (this.initialized) return this.firestore;
    const firebase = await import('../firebase/firebase.js');
    this.firestore = await firebase.getFirestoreInstance();
    if (typeof firebase.getAuthInstance === 'function') {
      this.auth = await firebase.getAuthInstance().catch(() => null);
    }
    this.initialized = true;
    return this.firestore;
  }

  async _ensureInitialized() {
    if (!this.initialized || !this.firestore) await this.initialize();
    return this.firestore;
  }

  _chunk(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
  }

  _readCache(store, key, ttl) {
    const entry = store.get(key);
    if (entry && Date.now() - entry.timestamp < ttl) return entry.data;
    if (entry) store.delete(key);
    return null;
  }

  _writeCache(store, key, data, maxEntries = 0) {
    if (maxEntries > 0) {
      store.delete(key);
      while (store.size >= maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    }
    store.set(key, { data, timestamp: Date.now() });
  }

  /**
   * Drop cached edge/list/presence entries involving `userId`.
   * Pass `{ preserveSafety: true }` on follow/unfollow/request/profile updates
   * so safety edge sets (`blocks`/`mutes`/`restricts`) remain hot and never
   * force redundant cold safety queries on subsequent Follow taps.
   */
  invalidate(userId, options = {}) {
    if (!userId) return;
    const preserveSafety = options?.preserveSafety === true;
    const pair = Array.isArray(options?.preserveRelationshipPair) && options.preserveRelationshipPair.length === 2
      ? options.preserveRelationshipPair
      : null;
    const preservedEdgeKeys = pair
      ? new Set([`edge_${pair[0]}_${pair[1]}`, `edge_${pair[1]}_${pair[0]}`])
      : null;
    const preservedFollowKeys = pair
      ? new Set([
          `follow_${pair[0]}_${pair[1]}_req`,
          `follow_${pair[0]}_${pair[1]}_noreq`,
          `follow_${pair[1]}_${pair[0]}_req`,
          `follow_${pair[1]}_${pair[0]}_noreq`,
        ])
      : null;
    const preservedWarmFwd = pair ? (this.edgeCache.get(`edge_${pair[0]}_${pair[1]}`)?.data || null) : null;
    const preservedWarmRev = pair ? (this.edgeCache.get(`edge_${pair[1]}_${pair[0]}`)?.data || null) : null;

    for (const key of [...this.edgeCache.keys()]) {
      if (key.includes(userId) && !preservedEdgeKeys?.has(key)) this.edgeCache.delete(key);
    }
    for (const key of [...this.followEdgeCache.keys()]) {
      if (key.includes(userId) && !preservedFollowKeys?.has(key)) this.followEdgeCache.delete(key);
    }
    if (!preserveSafety) {
      for (const key of [...this.blockCache.keys()]) {
        if (key.includes(userId)) this.blockCache.delete(key);
      }
    }
    for (const key of [...this.listCache.keys()]) {
      if (!key.includes(userId)) continue;
      if (
        preserveSafety &&
        (key.startsWith('hidden_') ||
          key.startsWith('list_blocked_') ||
          key.startsWith('list_blocked_by_') ||
          key.startsWith('list_muted_') ||
          key.startsWith('list_restricted_'))
      ) {
        continue;
      }
      this.listCache.delete(key);
    }
    if (!preserveSafety) {
      for (const [key, entry] of [...this.actorEdgeSetCache.entries()]) {
        if (key.includes(userId) || entry?.data?.has?.(userId)) {
          this.actorEdgeSetCache.delete(key);
        }
      }
      invalidateWarmSafetyGraph(userId);
    }
    this.rawProfileCache.delete(userId);
    invalidateWarmRelationshipsForUser(userId);
    if (pair) {
      if (preservedWarmFwd) writeWarmRelationship(pair[0], pair[1], preservedWarmFwd);
      if (preservedWarmRev) writeWarmRelationship(pair[1], pair[0], preservedWarmRev);
    }
    for (const key of [...this.presenceCache.keys()]) {
      if (key === userId || key.includes(userId)) this.presenceCache.delete(key);
    }
  }

  /**
   * Atomically update follow state & counts in memory caches so rapid Follow/Unfollow
   * taps and back-navigation stay instantaneous without scorching safety caches.
   */
  applyFollowMutation(followerId, followingId, { isFollowing = false, requestStatus = null, deltaApplied = 0 } = {}) {
    if (!followerId || !followingId) return;

    const fwdKey = `edge_${followerId}_${followingId}`;
    const cachedFwd = this.edgeCache.get(fwdKey)?.data;
    const prevFollowing = cachedFwd ? Boolean(cachedFwd.isFollowing) : null;
    const nextIsFollowing = Boolean(isFollowing);
    const prevMutual = cachedFwd ? Boolean(cachedFwd.isMutualFriend) : null;
    const nextMutualFwd = cachedFwd ? Boolean(nextIsFollowing && cachedFwd.isFollower) : null;
    if (cachedFwd) {
      const nextFwd = {
        ...cachedFwd,
        isFollowing: nextIsFollowing,
        isMutualFriend: Boolean(nextMutualFwd),
        requestStatus: nextIsFollowing ? null : (requestStatus ?? null),
      };
      this._writeCache(this.edgeCache, fwdKey, nextFwd);
      writeWarmRelationship(followerId, followingId, nextFwd);
    }

    const revKey = `edge_${followingId}_${followerId}`;
    const cachedRev = this.edgeCache.get(revKey)?.data;
    if (cachedRev) {
      const nextRev = {
        ...cachedRev,
        isFollower: nextIsFollowing,
        isMutualFriend: Boolean(cachedRev.isFollowing && nextIsFollowing),
      };
      this._writeCache(this.edgeCache, revKey, nextRev);
      writeWarmRelationship(followingId, followerId, nextRev);
    }

    for (const suffix of ['req', 'noreq']) {
      const fKey = `follow_${followerId}_${followingId}_${suffix}`;
      const fEntry = this.followEdgeCache.get(fKey)?.data;
      const baseEntry = fEntry || cachedFwd || {
        targetId: followingId,
        isFollower: Boolean(cachedRev?.isFollowing),
      };
      this._writeCache(this.followEdgeCache, fKey, {
        ...baseEntry,
        targetId: followingId,
        isFollowing: nextIsFollowing,
        isMutualFriend: Boolean(nextIsFollowing && baseEntry.isFollower),
        requestStatus: nextIsFollowing ? null : (suffix === 'req' ? (requestStatus ?? null) : null),
      });
    }

    if (deltaApplied !== 0) {
      const targetRaw = this.rawProfileCache.get(followingId)?.data;
      if (targetRaw) {
        const nextFollowerCount = Math.max(0, resolveCount(targetRaw.followerCount, targetRaw.followersCount) + deltaApplied);
        this._writeCache(this.rawProfileCache, followingId, {
          ...targetRaw,
          followerCount: nextFollowerCount,
          followersCount: nextFollowerCount,
        }, MAX_RAW_PROFILE_CACHE);
      }
      const actorRaw = this.rawProfileCache.get(followerId)?.data;
      if (actorRaw) {
        const nextFollowingCount = Math.max(0, resolveCount(actorRaw.followingCount) + deltaApplied);
        this._writeCache(this.rawProfileCache, followerId, {
          ...actorRaw,
          followingCount: nextFollowingCount,
        }, MAX_RAW_PROFILE_CACHE);
      }
    }

    const mutualDelta =
      prevFollowing !== null && prevMutual !== null && nextMutualFwd !== null
        ? (nextMutualFwd === prevMutual ? 0 : (nextMutualFwd ? 1 : -1))
        : (cachedRev && prevFollowing !== null
            ? (Boolean(cachedRev.isFollowing && nextIsFollowing) === Boolean(cachedRev.isFollowing && prevFollowing)
                ? 0
                : (nextIsFollowing && cachedRev.isFollowing ? 1 : -1))
            : null);

    for (const key of [...this.listCache.keys()]) {
      if (
        key.startsWith(`list_followers_${followingId}_`) ||
        key.startsWith(`list_following_${followerId}_`) ||
        key.startsWith(`following_recent_${followerId}_`) ||
        key.startsWith(`list_friends_${followerId}_`) ||
        key.startsWith(`list_friends_${followingId}_`) ||
        (key.startsWith('mutualDetailed_') && (key.includes(followerId) || key.includes(followingId)))
      ) {
        this.listCache.delete(key);
        continue;
      }
      if (
        (key.startsWith(`friendCount_${followerId}_`) || key.startsWith(`friendCount_${followingId}_`))
      ) {
        if (mutualDelta === null) {
          this.listCache.delete(key);
        } else if (mutualDelta !== 0) {
          const prevCount = this.listCache.get(key)?.data;
          if (typeof prevCount === 'number') {
            this._writeCache(this.listCache, key, Math.max(0, prevCount + mutualDelta));
          }
        }
      }
    }

    if (deltaApplied !== 0 && followerId === this._viewerScope()) {
      patchWarmProfile(followerId, (existing) => ({
        followingCount: Math.max(0, resolveCount(existing.followingCount) + deltaApplied),
        ...(typeof existing.friendCount === 'number' && mutualDelta !== null && mutualDelta !== 0
          ? { friendCount: Math.max(0, existing.friendCount + mutualDelta) }
          : {}),
      }));
    }
  }

  /**
   * Atomically update safety edges (`block` | `mute` | `restrict`) across L1/L2 caches.
   */
  applySafetyMutation(actorId, targetId, kind, active) {
    if (!actorId || !targetId || !kind) return;
    const isActive = Boolean(active);

    const actorSetSpecs = {
      block: `blocks:blockerId:${actorId}:`,
      mute: `mutes:muterId:${actorId}:`,
      restrict: `restricts:restricterId:${actorId}:`,
    };
    const specCacheKey = actorSetSpecs[kind];
    if (specCacheKey) {
      const entry = this.actorEdgeSetCache.get(specCacheKey);
      if (entry?.data instanceof Set) {
        if (isActive) entry.data.add(targetId);
        else entry.data.delete(targetId);
        entry.timestamp = Date.now();
      }
    }

    if (kind === 'block') {
      const reverseSpecKey = `blocks:blockedId:${targetId}:`;
      const revEntry = this.actorEdgeSetCache.get(reverseSpecKey);
      if (revEntry?.data instanceof Set) {
        if (isActive) revEntry.data.add(actorId);
        else revEntry.data.delete(actorId);
        revEntry.timestamp = Date.now();
      }
      const fwdBlockKey = `block_${actorId}_${targetId}`;
      const cachedFwdBlock = this.blockCache.get(fwdBlockKey)?.data;
      this._writeCache(this.blockCache, fwdBlockKey, {
        isBlocking: isActive,
        isBlockedBy: Boolean(cachedFwdBlock?.isBlockedBy),
        isBlocked: isActive || Boolean(cachedFwdBlock?.isBlockedBy),
      });
      const revBlockKey = `block_${targetId}_${actorId}`;
      const cachedRevBlock = this.blockCache.get(revBlockKey)?.data;
      if (cachedRevBlock) {
        this._writeCache(this.blockCache, revBlockKey, {
          isBlocking: Boolean(cachedRevBlock.isBlocking),
          isBlockedBy: isActive,
          isBlocked: Boolean(cachedRevBlock.isBlocking) || isActive,
        });
      }
    }

    // Keep the complete relationship snapshots in step; a stale `edge_*`
    // entry otherwise keeps reporting "not blocked" after the mutation.
    const patchEdge = (viewer, target, field) => {
      const key = `edge_${viewer}_${target}`;
      const cached = this._readCache(this.edgeCache, key, EDGE_CACHE_TTL_MS);
      if (!cached) return;
      const next = { ...cached, [field]: isActive };
      next.isBlocked = Boolean(next.isBlocking) || Boolean(next.isBlockedBy);
      this._writeCache(this.edgeCache, key, next);
    };
    if (kind === 'block') {
      patchEdge(actorId, targetId, 'isBlocking');
      patchEdge(targetId, actorId, 'isBlockedBy');
    } else if (kind === 'mute') {
      patchEdge(actorId, targetId, 'isMuted');
    } else if (kind === 'restrict') {
      patchEdge(actorId, targetId, 'isRestricted');
    }

    const hiddenKey = `hidden_${actorId}`;
    const hiddenEntry = this.listCache.get(hiddenKey);
    if (hiddenEntry && Array.isArray(hiddenEntry.data) && (kind === 'block' || kind === 'mute')) {
      const set = new Set(hiddenEntry.data);
      if (isActive) set.add(targetId);
      else set.delete(targetId);
      this._writeCache(this.listCache, hiddenKey, [...set]);
    }
    // A block hides content in both directions. The blocked party's cached
    // hidden set must learn about the actor immediately, or their feed keeps
    // serving the blocker's posts for the rest of the TTL.
    if (kind === 'block') {
      const targetHiddenKey = `hidden_${targetId}`;
      const targetHidden = this.listCache.get(targetHiddenKey);
      if (targetHidden && Array.isArray(targetHidden.data)) {
        const set = new Set(targetHidden.data);
        if (isActive) set.add(actorId);
        else set.delete(actorId);
        this._writeCache(this.listCache, targetHiddenKey, [...set]);
      }
      const patchBlockedPairs = (key, id) => {
        const entry = this.listCache.get(key);
        if (!entry || !Array.isArray(entry.data)) return;
        const set = new Set(entry.data);
        if (isActive) set.add(id);
        else set.delete(id);
        this._writeCache(this.listCache, key, [...set]);
      };
      patchBlockedPairs(`blocked_pairs_${actorId}`, targetId);
      patchBlockedPairs(`blocked_pairs_${targetId}`, actorId);
    }

    if (actorId === this._viewerScope()) {
      const warmPatch = {};
      if (kind === 'block') warmPatch[isActive ? 'addBlocked' : 'removeBlocked'] = targetId;
      if (kind === 'mute') warmPatch[isActive ? 'addMuted' : 'removeMuted'] = targetId;
      if (kind === 'restrict') warmPatch[isActive ? 'addRestricted' : 'removeRestricted'] = targetId;
      patchWarmSafetyGraph(actorId, warmPatch);
    } else if (kind === 'block' && targetId === this._viewerScope()) {
      patchWarmSafetyGraph(targetId, { [isActive ? 'addBlockedBy' : 'removeBlockedBy']: actorId });
    }
  }

  clearCache() {
    this.edgeCache.clear();
    this.followEdgeCache.clear();
    this.blockCache.clear();
    this.listCache.clear();
    this.actorEdgeSetCache.clear();
    this.rawProfileCache.clear();
    this.presenceCache.clear();
    this._skipWarmAfterClear = true;
  }

  /**
   * Hydrate L1 `actorEdgeSetCache` from the viewer's warm safety graph (SWR) so
   * high-frequency checks (Follow button, Message send, Comments) resolve in <1ms
   * without waiting for cold composite index queries. Stale (>90s) warm caches
   * trigger a single deduped background refresh.
   */
  _seedWarmSafetyIntoL1(viewerId) {
    if (!viewerId || this._skipWarmAfterClear || viewerId !== this._viewerScope()) return false;
    const warmMeta = readWarmSafetyGraphWithMeta(viewerId);
    if (!warmMeta?.data) return false;
    const { data, ageMs } = warmMeta;
    let seeded = false;
    const seedSpec = (key, arr) => {
      if (!Array.isArray(arr)) return;
      if (!this._readCache(this.actorEdgeSetCache, key, EDGE_CACHE_TTL_MS)) {
        this._writeCache(this.actorEdgeSetCache, key, new Set(arr), 250);
        seeded = true;
      }
    };
    seedSpec(`blocks:blockerId:${viewerId}:`, data.blockedIds);
    seedSpec(`blocks:blockedId:${viewerId}:`, data.blockedByIds);
    seedSpec(`mutes:muterId:${viewerId}:`, data.mutedIds);
    seedSpec(`restricts:restricterId:${viewerId}:`, data.restrictedIds);
    if (ageMs > 90 * 1000) {
      void this.warmSessionSafetyGraph(viewerId);
    }
    return seeded;
  }

  /** Non-blocking background refresh of the signed-in viewer's safety edges. */
  async warmSessionSafetyGraph(userId) {
    if (!userId) return null;
    if (this.auth?.currentUser?.uid && userId !== this.auth.currentUser.uid) return null;
    this._skipWarmAfterClear = false;
    const inflightKey = `warmSafety_${userId}`;
    const existing = this.inflight.get(inflightKey);
    if (existing) return existing;
    const req = (async () => {
      try {
        await this._ensureInitialized();
        if (userId !== this._viewerScope()) return null;
        const [blocked, blockedBy, muted, restricted] = await Promise.all([
          this._collectEdgesBounded(userId, 'blocked', 5000),
          this._collectEdgesBounded(userId, 'blocked_by', 5000),
          this._collectEdgesBounded(userId, 'muted', 5000),
          this._collectEdgesBounded(userId, 'restricted', 5000),
        ]);
        if (blocked.complete) {
          this._writeCache(this.actorEdgeSetCache, `blocks:blockerId:${userId}:`, new Set(blocked.ids), 250);
        }
        if (blockedBy.complete) {
          this._writeCache(this.actorEdgeSetCache, `blocks:blockedId:${userId}:`, new Set(blockedBy.ids), 250);
        }
        if (muted.complete) {
          this._writeCache(this.actorEdgeSetCache, `mutes:muterId:${userId}:`, new Set(muted.ids), 250);
        }
        if (restricted.complete) {
          this._writeCache(this.actorEdgeSetCache, `restricts:restricterId:${userId}:`, new Set(restricted.ids), 250);
        }
        if (blocked.complete && blockedBy.complete && muted.complete) {
          const prevWarm = readWarmSafetyGraph(userId) || {};
          writeWarmSafetyGraph(userId, {
            ...prevWarm,
            blockedIds: blocked.ids,
            blockedByIds: blockedBy.ids,
            mutedIds: muted.ids,
            ...(restricted.complete ? { restrictedIds: restricted.ids } : {}),
          });
          this._writeCache(this.listCache, `hidden_${userId}`, [
            ...new Set([...blocked.ids, ...blockedBy.ids, ...muted.ids, ...(restricted.complete ? restricted.ids : [])]),
          ]);
        }
        return true;
      } catch (err) {
        logger.debug('[SocialGraph] background safety warm skipped', { userId, error: err?.message });
        return false;
      } finally {
        if (this.inflight.get(inflightKey) === req) this.inflight.delete(inflightKey);
      }
    })();
    this.inflight.set(inflightKey, req);
    return req;
  }

  /**
   * Read the edges where `viewerId` is the actor and the other party is one of
   * `otherIds`. `blocks`/`mutes`/`restricts` rules authorise on
   * `resource.data.<actorField> == uid()`, which a `documentId() in [...]`
   * query cannot prove — so we constrain the actor field with `==` and the
   * other party with `in`. Chunked to 30 for the `in` cap. Returns the set of
   * `${actorId}_${otherId}` keys.
   */
  async _actorScopedIds(viewerId, otherIds, { collection: collectionName, actorField, otherField, equals = null }) {
    const { collection, query, where, getDocs, startAfter, limit: fLimit } = await import('firebase/firestore');
    const found = new Set();
    const unique = [...new Set(otherIds)].filter(Boolean);
    if (!viewerId || unique.length === 0) return found;

    const otherSet = new Set(unique);
    const equalsEntries = Object.entries(equals || {});
    const equalsKey = equalsEntries.map(([k, v]) => `${k}=${v}`).join(',');
    const specKey = `${collectionName}:${actorField}:${otherField}:${equalsKey}`;
    const actorCacheKey = `${collectionName}:${actorField}:${viewerId}:${equalsKey}`;

    const warmField = (() => {
      if (equalsEntries.length > 0) return null;
      if (collectionName === 'blocks' && actorField === 'blockerId') return 'blockedIds';
      if (collectionName === 'blocks' && actorField === 'blockedId') return 'blockedByIds';
      if (collectionName === 'mutes' && actorField === 'muterId') return 'mutedIds';
      if (collectionName === 'restricts' && actorField === 'restricterId') return 'restrictedIds';
      return null;
    })();

    let cachedActorSet = this._readCache(this.actorEdgeSetCache, actorCacheKey, EDGE_CACHE_TTL_MS);
    if (!cachedActorSet && warmField) {
      this._seedWarmSafetyIntoL1(viewerId);
      cachedActorSet = this._readCache(this.actorEdgeSetCache, actorCacheKey, EDGE_CACHE_TTL_MS);
      if (!cachedActorSet && viewerId === this._viewerScope()) {
        void this.warmSessionSafetyGraph(viewerId);
      }
    }
    if (cachedActorSet) {
      for (const other of unique) {
        if (cachedActorSet.has(other)) found.add(`${viewerId}_${other}`);
      }
      return found;
    }

    const sortedKey = unique.length === 1 ? unique[0] : [...unique].sort().join(',');
    const inflightKey = `actor:${specKey}:${viewerId}:${sortedKey}`;
    const existingInflight = this.inflight.get(inflightKey);
    if (existingInflight) {
      return new Set(await existingInflight);
    }

    const QUERY_TIMEOUT_MS = adaptiveTimeoutMs(4000);
    const FALLBACK_TIMEOUT_MS = adaptiveTimeoutMs(4500);

    const runWithTimeout = async (promise, timeoutMs = QUERY_TIMEOUT_MS) => {
      let timerId;
      return Promise.race([
        promise,
        new Promise((_, reject) => {
          timerId = setTimeout(() => reject(new Error(`SocialGraph query timeout (${collectionName})`)), timeoutMs);
        }),
      ]).finally(() => {
        if (timerId) clearTimeout(timerId);
      });
    };

    const runQueryTask = (async () => {

    const runSingleFieldFallback = async () => {
      // Single-field actor-equality query is always index-free and rules-provable.
      // It must page to exhaustion: a single 500-row read silently stopped hiding
      // after the 500th edge, and the old code cached that truncated set.
      try {
        const actorTargets = equalsEntries.length === 0 ? new Set() : null;
        let lastDoc = null;
        let complete = false;
        let resolvedAll = false;
        for (let page = 0; page < 20; page += 1) {
          const constraints = [
            collection(this.firestore, collectionName),
            where(actorField, '==', viewerId),
          ];
          if (lastDoc) constraints.push(startAfter(lastDoc));
          const fbSnap = await runWithTimeout(
            getDocs(query(...constraints, fLimit(500))),
            FALLBACK_TIMEOUT_MS
          );
          fbSnap.forEach((d) => {
            const data = d.data() || {};
            const other = data[otherField];
            if (!other) return;
            for (const [field, value] of equalsEntries) {
              if (data[field] !== value) return;
            }
            if (actorTargets) actorTargets.add(other);
            if (otherSet.has(other)) found.add(`${viewerId}_${other}`);
          });
          if (fbSnap.docs.length < 500) {
            complete = true;
            break;
          }
          lastDoc = fbSnap.docs[fbSnap.docs.length - 1];
          if (unique.every((other) => found.has(`${viewerId}_${other}`))) {
            resolvedAll = true;
            break;
          }
        }
        // A safety collection that could not be read to exhaustion must not
        // return a partial set: a missing block/mute would leak content.
        if (!complete && !resolvedAll && warmField) {
          throw new Error(`SocialGraph fallback read incomplete (${collectionName})`);
        }
        if (complete && actorTargets) {
          this._writeCache(this.actorEdgeSetCache, actorCacheKey, actorTargets, 250);
          if (warmField && viewerId === this._viewerScope()) {
            const prevWarm = readWarmSafetyGraph(viewerId) || {};
            writeWarmSafetyGraph(viewerId, { ...prevWarm, [warmField]: [...actorTargets] });
          }
        }
      } catch (fbErr) {
        const fbMsg = String(fbErr?.message || '').toLowerCase();
        const fbCode = String(fbErr?.code || '').toLowerCase();
        const isTransient = fbMsg.includes('timeout') || fbCode === 'deadline-exceeded' || fbCode === 'unavailable';
        if (isTransient && warmField && viewerId === this._viewerScope()) {
          const warm = readWarmSafetyGraph(viewerId);
          if (warm && Array.isArray(warm[warmField])) {
            const warmSet = new Set(warm[warmField]);
            for (const other of unique) {
              if (warmSet.has(other)) found.add(`${viewerId}_${other}`);
            }
            logger.warn('[SocialGraph] fallback query timed out; using warm safety graph', { specKey });
            return;
          }
        }
        throw fbErr;
      }
    };

    if (this._actorFallbackSpecs.has(specKey)) {
      await runSingleFieldFallback();
      return found;
    }

    for (const chunk of this._chunk(unique, IN_CHUNK)) {
      if (chunk.length === 0) continue;
      const constraints = [
        collection(this.firestore, collectionName),
        where(actorField, '==', viewerId),
        where(otherField, 'in', chunk),
      ];
      for (const [field, value] of equalsEntries) {
        constraints.push(where(field, '==', value));
      }
      // Keep the cap inline in the `query(...)` argument list: the Firebase cost
      // analyzer reads the call site textually, so a hoisted limit reads as an
      // unbounded collection read.
      try {
        const snap = await runWithTimeout(getDocs(query(...constraints, fLimit(chunk.length))));
        snap.forEach((d) => {
          const data = d.data() || {};
          const other = data[otherField];
          if (other) found.add(`${viewerId}_${other}`);
        });
      } catch (err) {
        const msg = String(err?.message || '').toLowerCase();
        const code = String(err?.code || '').toLowerCase();
        const isMissingIndex = code === 'failed-precondition' || msg.includes('requires an index');
        const isTimeout = msg.includes('timeout') || code === 'deadline-exceeded';
        if (isMissingIndex || isTimeout) {
          // A transient timeout must not permanently degrade safety reads to the
          // lossy single-field path; only a real missing index is a stable reason.
          if (isMissingIndex) this._actorFallbackSpecs.add(specKey);
          logger.warn('[SocialGraph] _actorScopedIds falling back to single-field actor query', {
            specKey,
            reason: isMissingIndex ? 'missing-index' : 'timeout',
          });
          await runSingleFieldFallback();
          return found;
        }
        throw err;
      }
    }
    return found;
    })();

    this.inflight.set(inflightKey, runQueryTask);
    try {
      return await runQueryTask;
    } finally {
      if (this.inflight.get(inflightKey) === runQueryTask) {
        this.inflight.delete(inflightKey);
      }
    }
  }

  /**
   * Lightweight two-query block check for high-frequency actions (Follow, Send Message)
   * that only need to verify neither party blocked the other. Checks full edgeCache,
   * dedicated blockCache, and complete actor safety sets first before querying `blocks`.
   */
  async getBlockStatus(viewerId, targetId) {
    if (!viewerId || !targetId || viewerId === targetId) {
      return { isBlocking: false, isBlockedBy: false, isBlocked: false };
    }
    const edgeCached = this._readCache(this.edgeCache, `edge_${viewerId}_${targetId}`, EDGE_CACHE_TTL_MS);
    if (edgeCached) {
      return {
        isBlocking: Boolean(edgeCached.isBlocking),
        isBlockedBy: Boolean(edgeCached.isBlockedBy),
        isBlocked: Boolean(edgeCached.isBlocked),
      };
    }
    const cacheKey = `block_${viewerId}_${targetId}`;
    const blockCached = this._readCache(this.blockCache, cacheKey, EDGE_CACHE_TTL_MS);
    if (blockCached) return blockCached;

    let cachedOutSet = this._readCache(this.actorEdgeSetCache, `blocks:blockerId:${viewerId}:`, EDGE_CACHE_TTL_MS);
    let cachedInSet = this._readCache(this.actorEdgeSetCache, `blocks:blockedId:${viewerId}:`, EDGE_CACHE_TTL_MS);
    if ((!cachedOutSet || !cachedInSet) && this._seedWarmSafetyIntoL1(viewerId)) {
      cachedOutSet = cachedOutSet || this._readCache(this.actorEdgeSetCache, `blocks:blockerId:${viewerId}:`, EDGE_CACHE_TTL_MS);
      cachedInSet = cachedInSet || this._readCache(this.actorEdgeSetCache, `blocks:blockedId:${viewerId}:`, EDGE_CACHE_TTL_MS);
    }
    if (cachedOutSet && cachedInSet) {
      const isBlocking = cachedOutSet.has(targetId);
      const isBlockedBy = cachedInSet.has(targetId);
      const status = { isBlocking, isBlockedBy, isBlocked: isBlocking || isBlockedBy };
      this._writeCache(this.blockCache, cacheKey, status);
      return status;
    }

    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    this._skipWarmAfterClear = false;
    const req = (async () => {
      try {
        await this._ensureInitialized();
        const fetchBlocks = () => Promise.all([
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.block.out),
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.block.in),
        ]);
        const readWarmBlock = () => {
          if (viewerId !== this._viewerScope()) return null;
          const warm = readWarmSafetyGraph(viewerId);
          if (!warm || (!Array.isArray(warm.blockedIds) && !Array.isArray(warm.blockedByIds))) return null;
          const isBlocking = new Set(warm.blockedIds || []).has(targetId);
          const isBlockedBy = new Set(warm.blockedByIds || []).has(targetId);
          return { isBlocking, isBlockedBy, isBlocked: isBlocking || isBlockedBy };
        };

        let results;
        try {
          results = await fetchBlocks();
        } catch (firstErr) {
          const msg = String(firstErr?.message || '').toLowerCase();
          const code = String(firstErr?.code || '').toLowerCase();
          const isTimeout = msg.includes('timeout') || code === 'deadline-exceeded';
          const isUnavailable = code === 'unavailable';
          if (isTimeout || isUnavailable) {
            const warmStatus = readWarmBlock();
            if (warmStatus) {
              this._writeCache(this.blockCache, cacheKey, warmStatus);
              return warmStatus;
            }
          }
          if (!isUnavailable) throw firstErr;
          await new Promise((r) => setTimeout(r, 150));
          results = await fetchBlocks();
        }
        const [blockOut, blockIn] = results;
        const isBlocking = blockOut.has(`${viewerId}_${targetId}`);
        const isBlockedBy = blockIn.has(`${viewerId}_${targetId}`);
        const status = { isBlocking, isBlockedBy, isBlocked: isBlocking || isBlockedBy };
        this._writeCache(this.blockCache, cacheKey, status);
        return status;
      } catch (err) {
        logger.warn('[SocialGraph] block status read failed', { viewerId, targetId, error: err?.message });
        const msg = String(err?.message || '').toLowerCase();
        const code = String(err?.code || '').toLowerCase();
        if (msg.includes('timeout') || code === 'deadline-exceeded' || code === 'unavailable') {
          const friendly = new Error('Could not verify connection privacy right now — please try again.');
          friendly.cause = err;
          throw friendly;
        }
        throw err;
      } finally {
        this.inflight.delete(cacheKey);
      }
    })();

    this.inflight.set(cacheKey, req);
    return req;
  }

  /**
   * Non-authoritative relationship peek for first-paint UI seeding. Never use
   * this for an access decision: `getRelationship` is the authoritative read.
   */
  peekRelationship(viewerId, targetId) {
    if (!viewerId || !targetId) return null;
    if (viewerId === targetId) return { ...emptyEdge(targetId, true), canMessage: true, canViewPrivate: true };
    const cacheKey = `edge_${viewerId}_${targetId}`;
    const cached = this._readCache(this.edgeCache, cacheKey, EDGE_CACHE_TTL_MS);
    if (cached) return cached;
    return readWarmRelationship(viewerId, targetId);
  }

  /**
   * Resolve the relationship between `viewerId` and a single `targetId`.
   * Bounded: one actor-scoped list query per edge family (follow out/in,
   * block out/in, mute, restrict), each a single-value `in`. Point reads of the
   * safety edges are avoided on purpose: a missing edge makes a `resource.data`
   * rule evaluate to a permission error, so a point read cannot answer "are we
   * blocked?" (N033).
   */
  async getRelationship(viewerId, targetId) {
    if (!viewerId || !targetId) return emptyEdge(targetId);
    if (viewerId === targetId) return { ...emptyEdge(targetId, true), canMessage: true, canViewPrivate: true };

    const cacheKey = `edge_${viewerId}_${targetId}`;
    const cached = this._readCache(this.edgeCache, cacheKey, EDGE_CACHE_TTL_MS);
    if (cached) return cached;

    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    const req = (async () => {
      try {
        await this._ensureInitialized();
        const currentAuthUid = this.auth?.currentUser?.uid || null;
        const canReadViewerPrivate = !currentAuthUid || currentAuthUid === viewerId;
        const emptySet = new Set();
        const fetchAllEdges = () => Promise.all([
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.follow.out),
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.follow.in),
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.block.out),
          this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.block.in),
          canReadViewerPrivate
            ? this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.mute.out)
            : Promise.resolve(emptySet),
          canReadViewerPrivate
            ? this._actorScopedIds(viewerId, [targetId], EDGE_ACTOR_SPECS.restrict.out)
            : Promise.resolve(emptySet),
          // A follow against a private target files `follow_requests/{from}_{to}`
          // with `status: 'pending'` and no follow edge; the capability engine
          // needs that state to render Requested rather than an open Follow.
          canReadViewerPrivate
            ? this._actorScopedIds(viewerId, [targetId], {
                collection: 'follow_requests',
                actorField: 'fromUserId',
                otherField: 'toUserId',
                equals: { status: 'pending' },
              })
            : Promise.resolve(emptySet),
        ]);
        let results;
        try {
          results = await fetchAllEdges();
        } catch (firstErr) {
          const msg = String(firstErr?.message || '').toLowerCase();
          const code = String(firstErr?.code || '').toLowerCase();
          const isTransient = msg.includes('timeout') || code === 'unavailable' || code === 'deadline-exceeded';
          if (!isTransient) throw firstErr;
          await new Promise((r) => setTimeout(r, 250));
          try {
            results = await fetchAllEdges();
          } catch (retryErr) {
            const retryMsg = String(retryErr?.message || '').toLowerCase();
            const retryCode = String(retryErr?.code || '').toLowerCase();
            const stillTransient = retryMsg.includes('timeout') || retryCode === 'unavailable' || retryCode === 'deadline-exceeded';
            const warmSafety = viewerId === this._viewerScope() ? readWarmSafetyGraph(viewerId) : null;
            if (
              stillTransient &&
              warmSafety &&
              Array.isArray(warmSafety.blockedIds) &&
              Array.isArray(warmSafety.blockedByIds)
            ) {
              const { doc, getDoc } = await import('firebase/firestore');
              const [fOutSnap, fInSnap, reqSnap] = await Promise.all([
                getDoc(doc(this.firestore, 'follows', `${viewerId}_${targetId}`)).catch(() => null),
                getDoc(doc(this.firestore, 'follows', `${targetId}_${viewerId}`)).catch(() => null),
                canReadViewerPrivate
                  ? getDoc(doc(this.firestore, 'follow_requests', `${viewerId}_${targetId}`)).catch(() => null)
                  : Promise.resolve(null),
              ]);
              const isFollowing = Boolean(fOutSnap?.exists?.());
              const isFollower = Boolean(fInSnap?.exists?.());
              const isBlocking = new Set(warmSafety.blockedIds).has(targetId);
              const isBlockedBy = new Set(warmSafety.blockedByIds).has(targetId);
              const edge = {
                uid: targetId,
                isFollowing,
                isFollower,
                isMutualFriend: isFollowing && isFollower,
                isBlocking,
                isBlockedBy,
                isBlocked: isBlocking || isBlockedBy,
                isMuted: new Set(warmSafety.mutedIds || []).has(targetId),
                isRestricted: new Set(warmSafety.restrictedIds || []).has(targetId),
                requestStatus: reqSnap?.exists?.() && reqSnap.data()?.status === 'pending' ? 'pending' : null,
              };
              this._writeCache(this.edgeCache, cacheKey, edge);
              writeWarmRelationship(viewerId, targetId, edge);
              return edge;
            }
            throw retryErr;
          }
        }
        const [followOut, followIn, blockOut, blockIn, muteOut, restrictOut, pendingOut] = results;
        const isFollowing = followOut.has(`${viewerId}_${targetId}`);
        const isFollower = followIn.has(`${viewerId}_${targetId}`);
        const isBlocking = blockOut.has(`${viewerId}_${targetId}`);
        const isBlockedBy = blockIn.has(`${viewerId}_${targetId}`);
        const edge = {
          uid: targetId,
          isFollowing,
          isFollower,
          isMutualFriend: isFollowing && isFollower,
          isBlocking,
          isBlockedBy,
          isBlocked: isBlocking || isBlockedBy,
          isMuted: muteOut.has(`${viewerId}_${targetId}`),
          isRestricted: restrictOut.has(`${viewerId}_${targetId}`),
          requestStatus: pendingOut.has(`${viewerId}_${targetId}`) ? 'pending' : null,
        };
        this._writeCache(this.edgeCache, cacheKey, edge);
        writeWarmRelationship(viewerId, targetId, edge);
        return edge;
      } catch (err) {
        // Relationship state includes blocks/mutes/restricts. Returning an empty
        // edge on a failed read would turn a permission/network failure into an
        // authorization bypass. Let callers fail closed instead.
        logger.warn('[SocialGraph] relationship read failed', { viewerId, targetId, error: err?.message });
        throw err;
      } finally {
        this.inflight.delete(cacheKey);
      }
    })();

    this.inflight.set(cacheKey, req);
    return req;
  }

  /**
   * Batch-resolve the relationship between `viewerId` and many targets.
   * Bounded: follow reads are id-set based (chunked to 30); the safety edges
   * (block/mute/restrict) are read with the actor-equality + other-party-`in`
   * shape the rules can prove, so a denied list query can never silently drop
   * block/mute masking.
   */
  async getEdgeSet(viewerId, targetIds, options = {}) {
    const include = options.include || ['follow', 'block', 'mute', 'restrict'];
    const targets = [...new Set((targetIds || []).filter(Boolean))];
    const result = new Map();
    for (const t of targets) result.set(t, emptyEdge(t, t === viewerId));
    if (!viewerId) return result;

    const others = targets.filter((t) => t !== viewerId);
    if (others.length === 0) return result;

    const currentAuthUid = this.auth?.currentUser?.uid || null;
    const canReadViewerPrivate = !currentAuthUid || currentAuthUid === viewerId;
    // Only query `follow_requests` and private safety edges (`blocks`/`mutes`/`restricts`)
    // when `viewerId` matches the signed-in caller; Firestore rules scope these reads to `uid()`.
    const allowRequestRead = options.includeRequests !== false && canReadViewerPrivate;
    const isFollowOnly =
      include.includes('follow') &&
      (!canReadViewerPrivate || (!include.includes('block') && !include.includes('mute') && !include.includes('restrict')));

    // Reuse complete edgeCache hits first (and isolated followEdgeCache for follow-only calls)
    // so repeat visits / ConnectionsScreen / PostCard hydration avoid duplicate Firestore reads.
    const uncachedOthers = [];
    for (const t of others) {
      const cached = this._readCache(this.edgeCache, `edge_${viewerId}_${t}`, EDGE_CACHE_TTL_MS);
      if (cached) {
        result.set(t, cached);
        continue;
      }
      if (isFollowOnly) {
        const followCached = this._readCache(
          this.followEdgeCache,
          `follow_${viewerId}_${t}_${allowRequestRead ? 'req' : 'noreq'}`,
          EDGE_CACHE_TTL_MS
        );
        if (followCached) {
          result.set(t, followCached);
          continue;
        }
      }
      uncachedOthers.push(t);
    }
    if (uncachedOthers.length === 0) return result;

    const needFollow = include.includes('follow');
    const needBlock = include.includes('block') && canReadViewerPrivate;
    const needMute = include.includes('mute') && canReadViewerPrivate;
    const needRestrict = include.includes('restrict') && canReadViewerPrivate;

    try {
      await this._ensureInitialized();

      const pendingRequestSpec = needFollow && allowRequestRead
        ? {
            collection: 'follow_requests',
            actorField: 'fromUserId',
            otherField: 'toUserId',
            equals: { status: 'pending' },
          }
        : null;
      const isFullEdge = needFollow && needBlock && needMute && needRestrict && canReadViewerPrivate;

      const [followOut, followIn, blockOut, blockIn, muteOut, restrictOut, pendingOut] = await Promise.all([
        needFollow ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.follow.out) : Promise.resolve(new Set()),
        needFollow ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.follow.in) : Promise.resolve(new Set()),
        needBlock ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.block.out) : Promise.resolve(new Set()),
        needBlock ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.block.in) : Promise.resolve(new Set()),
        needMute ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.mute.out) : Promise.resolve(new Set()),
        needRestrict ? this._actorScopedIds(viewerId, uncachedOthers, EDGE_ACTOR_SPECS.restrict.out) : Promise.resolve(new Set()),
        pendingRequestSpec
          ? this._actorScopedIds(viewerId, uncachedOthers, pendingRequestSpec)
          : Promise.resolve(new Set()),
      ]);

      for (const t of uncachedOthers) {
        const isFollowing = followOut.has(`${viewerId}_${t}`);
        const isFollower = followIn.has(`${viewerId}_${t}`);
        const isBlocking = blockOut.has(`${viewerId}_${t}`);
        const isBlockedBy = blockIn.has(`${viewerId}_${t}`);
        const edge = {
          uid: t,
          isFollowing,
          isFollower,
          isMutualFriend: isFollowing && isFollower,
          isBlocking,
          isBlockedBy,
          isBlocked: isBlocking || isBlockedBy,
          isMuted: muteOut.has(`${viewerId}_${t}`),
          isRestricted: restrictOut.has(`${viewerId}_${t}`),
          requestStatus: pendingOut.has(`${viewerId}_${t}`) ? 'pending' : null,
        };
        result.set(t, edge);
        // Only write complete relationship snapshots to edgeCache so a partial
        // `{ include: ['follow'] }` lookup never caches false block/mute flags.
        if (isFullEdge) {
          this._writeCache(this.edgeCache, `edge_${viewerId}_${t}`, edge);
        } else if (isFollowOnly) {
          this._writeCache(
            this.followEdgeCache,
            `follow_${viewerId}_${t}_${allowRequestRead ? 'req' : 'noreq'}`,
            edge
          );
        }
      }
    } catch (err) {
      // A partial/empty map would silently erase block and mute state for the
      // entire batch. Never return a successful-looking graph on read failure.
      logger.warn('[SocialGraph] batch edge read failed', { viewerId, count: uncachedOthers.length, error: err?.message });
      throw err;
    }
    return result;
  }

  /** Canonical friendship: both follow edges exist. */
  async areFriends(a, b) {
    if (!a || !b || a === b) return false;
    const edge = await this.getRelationship(a, b);
    return Boolean(edge.isFollowing && edge.isFollower);
  }

  /** Cache-scope token for the signed-in viewer ('anon' before auth). */
  _viewerScope() {
    try {
      return (
        this.auth?.currentUser?.uid ||
        (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) ||
        'anon'
      );
    } catch {
      return 'anon';
    }
  }

  /**
   * Bounded, index-backed, cursor-paged edge id list.
   * @param {string} userId
   * @param {'followers'|'following'|'blocked'|'muted'|'restricted'} kind
   */
  async listEdges(userId, kind, { limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    const spec = LIST_SPECS[kind];
    if (!spec) throw new Error(`Unknown edge kind: ${kind}`);
    if (!userId) return { ids: [], hasMore: false, nextCursor: null };

    const size = Math.min(Math.max(1, Number(limit) || DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    // The viewer is part of the key: rules authorize a list read per viewer, so
    // a page cached while the owner had "Everyone" visibility (or while a
    // different account was signed in on this device) must not be replayed to
    // someone who is no longer allowed to read it.
    const cacheKey = `list_${kind}_${userId}_${size}_${cursor?.id || ''}_${this._viewerScope()}`;
    const cached = this._readCache(this.listCache, cacheKey, LIST_CACHE_TTL_MS);
    if (cached) return cached;

    if (!cursor && SAFETY_EDGE_KINDS.has(kind)) {
      const actorCached = this._readCache(
        this.actorEdgeSetCache,
        `${spec.collection}:${spec.field}:${userId}:`,
        EDGE_CACHE_TTL_MS
      );
      if (actorCached && actorCached.size <= size) {
        const ids = [...actorCached];
        const cachedRes = { ids, hasMore: false, nextCursor: null, count: ids.length };
        this._writeCache(this.listCache, cacheKey, cachedRes);
        return cachedRes;
      }
    }

    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    const req = (async () => {
      await this._ensureInitialized();
      const viewerId = this._viewerScope();
      if (viewerId !== 'anon' && userId !== viewerId && ['followers', 'following', 'friends'].includes(kind)) {
        return this._listEdgesViaServer(userId, kind, { limit: size, cursor });
      }
      const { collection, query, where, orderBy, limit: fLimit, startAfter, getDocs } = await import('firebase/firestore');
      const unorderedKinds = (this._unorderedFallbackKinds ??= new Set());
      const hintKey = `sg_list_${kind}`;
      let snap;
      let usedUnorderedFallbackWithoutCursor = false;
      if (unorderedKinds.has(kind) || hasSparkIndexHint(hintKey)) {
        snap = await getDocs(query(
          collection(this.firestore, spec.collection),
          where(spec.field, '==', userId),
          ...(cursor ? [startAfter(cursor)] : []),
          fLimit(size)
        ));
      } else {
        try {
          snap = await getDocs(query(
            collection(this.firestore, spec.collection),
            where(spec.field, '==', userId),
            orderBy(spec.order),
            fLimit(size),
            ...(cursor ? [startAfter(cursor)] : [])
          ));
        } catch (err) {
          if (isMissingIndexError(err)) {
            unorderedKinds.add(kind);
            markSparkIndexMissing(hintKey);
            logger.warn('[SocialGraph] listEdges falling back to unordered single-field query (missing composite index)', { kind, hadCursor: Boolean(cursor) });
            usedUnorderedFallbackWithoutCursor = Boolean(cursor);
            snap = await getDocs(query(
              collection(this.firestore, spec.collection),
              where(spec.field, '==', userId),
              fLimit(size)
            ));
          } else {
            throw err;
          }
        }
      }
      const ids = snap.docs.map((d) => d.data()[spec.pick]).filter(Boolean);
      const hasMore = !usedUnorderedFallbackWithoutCursor && snap.docs.length === size;
      if (!cursor && !hasMore && SAFETY_EDGE_KINDS.has(kind)) {
        this._writeCache(
          this.actorEdgeSetCache,
          `${spec.collection}:${spec.field}:${userId}:`,
          new Set(ids),
          250
        );
        if (userId === this._viewerScope()) {
          const prevWarm = readWarmSafetyGraph(userId) || {};
          const warmKeyMap = {
            blocked: 'blockedIds',
            blocked_by: 'blockedByIds',
            muted: 'mutedIds',
            restricted: 'restrictedIds',
          };
          const warmKey = warmKeyMap[kind];
          if (warmKey) {
            writeWarmSafetyGraph(userId, { ...prevWarm, [warmKey]: ids });
          }
        }
      }
      const result = {
        ids,
        hasMore,
        nextCursor: hasMore ? snap.docs[snap.docs.length - 1] : null,
        count: ids.length,
      };
      this._writeCache(this.listCache, cacheKey, result);
      return result;
    })();

    this.inflight.set(cacheKey, req);
    try {
      return await req;
    } finally {
      if (this.inflight.get(cacheKey) === req) {
        this.inflight.delete(cacheKey);
      }
    }
  }

  /**
   * Third-party relationship lists are resolved by the social-gateway with
   * Admin credentials. A Firestore list rule cannot call get() on a field the
   * query does not constrain, and a client-writable visibility flag would be
   * forgeable; the server re-checks target privacy, block state and the
   * viewer's relationship before returning ids. The cursor is opaque to the UI.
   */
  async _listEdgesViaServer(userId, kind, { limit, cursor }) {
    const { callFunction, FUNCTIONS } = await import('./callableService.js');
    const token = cursor && typeof cursor.data !== 'function'
      ? { id: cursor.id, order: cursor.order }
      : null;
    const result = await callFunction(FUNCTIONS.GET_RELATIONSHIP_LIST, {
      userId,
      kind,
      limit,
      ...(token ? { cursor: token } : {}),
    });
    const ids = Array.isArray(result?.ids) ? result.ids.map(String).filter(Boolean) : [];
    return {
      ids,
      hasMore: result?.hasMore === true,
      nextCursor: result?.nextCursor || null,
      count: ids.length,
    };
  }

  /**
   * The viewer's following ids, newest follow first. The Following feed used
   * the generic `listEdges` order (by uid), so once the 120/300 cap was hit the
   * feed silently kept an arbitrary slice of follows. The server callable
   * (`functions/feed.js#getFollowingFeed`) already orders by `createdAt desc`;
   * this mirrors it with the same `(followerId, createdAt DESC)` index.
   */
  async listFollowingIdsByRecency(userId, { limit = 300 } = {}) {
    if (!userId) return { ids: [], hasMore: false };
    const size = Math.min(Math.max(1, Number(limit) || 300), 500);
    const cacheKey = `following_recent_${userId}_${size}_${this._viewerScope()}`;
    const cached = this._readCache(this.listCache, cacheKey, LIST_CACHE_TTL_MS);
    if (cached) return cached;
    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;
    const req = (async () => {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit: fLimit, getDocs } = await import('firebase/firestore');
      let snap;
      if (hasSparkIndexHint('sg_following_recency')) {
        snap = await getDocs(query(
          collection(this.firestore, 'follows'),
          where('followerId', '==', userId),
          fLimit(size)
        ));
      } else {
        try {
          snap = await getDocs(query(
            collection(this.firestore, 'follows'),
            where('followerId', '==', userId),
            orderBy('createdAt', 'desc'),
            fLimit(size)
          ));
        } catch (err) {
          if (isMissingIndexError(err)) {
            markSparkIndexMissing('sg_following_recency');
            logger.warn('[SocialGraph] listFollowingIdsByRecency falling back to unordered single-field query');
            snap = await getDocs(query(
              collection(this.firestore, 'follows'),
              where('followerId', '==', userId),
              fLimit(size)
            ));
          } else {
            throw err;
          }
        }
      }
      const ids = snap.docs.map((d) => d.data().followingId).filter(Boolean);
      const result = { ids, hasMore: snap.docs.length === size };
      this._writeCache(this.listCache, cacheKey, result);
      return result;
    })();
    this.inflight.set(cacheKey, req);
    try {
      return await req;
    } finally {
      if (this.inflight.get(cacheKey) === req) this.inflight.delete(cacheKey);
    }
  }

  _normalizeProfile(raw) {
    if (!raw) return null;
    const displayName = pickDisplayName([raw.displayName, raw.name], { fallback: null })
      || `user ${String(raw.id || raw.uid || '').slice(0, 6)}`;
    const username = pickHandle([raw.username, raw.handle]) || '';
    const lastActive = raw.lastActive?.toDate ? raw.lastActive.toDate() : (raw.lastActive ? new Date(raw.lastActive) : null);
    const isRecent = Boolean(lastActive && Date.now() - lastActive.getTime() < 5 * 60 * 1000);
    const isOnline = Boolean(raw.isOnline && isRecent);
    return {
      ...raw,
      id: raw.id || raw.uid,
      uid: raw.uid || raw.id,
      displayName,
      username,
      photoURL: getSafeAvatarUrl(raw.photoURL, displayName, raw.uid || raw.id || ''),
      followerCount: resolveCount(raw.followerCount, raw.followersCount),
      followingCount: resolveCount(raw.followingCount),
      postCount: resolveCount(raw.postCount, raw.postsCount),
      presence: {
        isOnline,
        status: isOnline ? 'online' : 'offline',
        lastActive: lastActive ? lastActive.toISOString() : null,
      },
    };
  }

  /**
   * Project one raw `users/{uid}` document for a viewer, applying the capability
   * decision exactly once. Shared by hydration and any single-profile surface.
   */
  projectProfile(raw, viewerId = null, edge = null) {
    if (!raw) return null;
    const uid = raw.uid || raw.id;
    const isOwner = Boolean(viewerId && viewerId === uid);
    const normalized = this._normalizeProfile(raw);
    const capabilities = resolveCapabilities({
      viewer: viewerId ? { uid: viewerId } : null,
      target: normalized,
      relationship: { isOwner, ...(edge || {}) },
    });
    return projectProfileForViewer(normalized, capabilities, { isOwner });
  }

  /**
   * Batched profile hydration. One `documentId() in` read per 30 ids — never one
   * profile fetch per follower.
   */
  async hydrateProfiles(userIds, { viewerId = null, edges = null, withPresence = false, withCounts = false } = {}) {
    const ids = [...new Set((userIds || []).filter(Boolean))].slice(0, MAX_HYDRATE_IDS);
    if (ids.length === 0) return [];
    await this._ensureInitialized();
    const { collection, query, where, getDocs, documentId, limit: fLimit } = await import('firebase/firestore');

    const byId = new Map();
    const cachedDocs = [];
    const fetchedDocs = [];
    const uncachedIds = [];
    for (const id of ids) {
      const cachedRaw = this._readCache(this.rawProfileCache, id, RAW_PROFILE_CACHE_TTL_MS);
      if (cachedRaw) {
        const copy = { ...cachedRaw };
        byId.set(id, copy);
        cachedDocs.push(copy);
      } else {
        uncachedIds.push(id);
      }
    }

    const fetchUserChunks = async () => {
      if (uncachedIds.length === 0) return;
      await Promise.all(
        this._chunk(uncachedIds, IN_CHUNK).map(async (chunk) => {
          const snap = await getDocs(
            query(
              collection(this.firestore, 'users'),
              where(documentId(), 'in', chunk),
              fLimit(chunk.length)
            )
          );
          snap.forEach((d) => {
            const raw = { id: d.id, uid: d.id, ...d.data() };
            fetchedDocs.push(raw);
            byId.set(d.id, raw);
          });
        })
      );
      if (fetchedDocs.length > 0) {
        if (withCounts) {
          await countersManager.applyAll({
            items: fetchedDocs,
            collection: 'users',
            fields: ['followerCount', 'followingCount'],
            scope: 'top',
            maxSyncItems: 15,
            skipDeferred: true,
          }).catch(() => fetchedDocs);
        }
        for (const raw of fetchedDocs) {
          this._writeCache(this.rawProfileCache, raw.id, { ...raw }, MAX_RAW_PROFILE_CACHE);
        }
      }
    };

    if (withCounts && cachedDocs.length > 0) {
      countersManager.hydrateFromCache({
        items: cachedDocs,
        collection: 'users',
        fields: ['followerCount', 'followingCount'],
        scope: 'top',
      });
    }

    const [, edgeMap] = await Promise.all([
      fetchUserChunks(),
      edges ? Promise.resolve(edges) : (viewerId ? this.getEdgeSet(viewerId, ids) : Promise.resolve(new Map())),
    ]);

    // Apply any already-cached presence entries synchronously; only query Firestore
    // `user_presence/{uid}` when the caller explicitly opts in with `withPresence: true`.
    if (viewerId) {
      const eligibleIds = [];
      for (const id of ids) {
        const raw = byId.get(id);
        if (!raw || !canReadPresence(raw, id, viewerId, edgeMap.get(id))) continue;
        const cachedPresence = this._readCache(this.presenceCache, id, EDGE_CACHE_TTL_MS);
        if (cachedPresence) {
          if (cachedPresence.present && cachedPresence.value) {
            raw.isOnline = cachedPresence.value.isOnline;
            raw.lastActive = cachedPresence.value.lastActive;
          }
        } else if (withPresence) {
          eligibleIds.push(id);
        }
      }
      if (withPresence && eligibleIds.length > 0) {
        let presenceTimer;
        const presence = await Promise.race([
          this._fetchPresenceMap(eligibleIds),
          new Promise((resolve) => {
            presenceTimer = setTimeout(() => {
              logger.debug('[SocialGraph] presence hydration timed out; rendering offline fallback', { count: eligibleIds.length });
              resolve(new Map());
            }, 2500);
          }),
        ]).finally(() => {
          if (presenceTimer) clearTimeout(presenceTimer);
        });
        for (const [id, p] of presence) {
          const raw = byId.get(id);
          if (raw) { raw.isOnline = p.isOnline; raw.lastActive = p.lastActive; }
        }
      }
    }

    return ids
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((raw) => {
        const edge = edgeMap.get(raw.id);
        const projected = this.projectProfile(raw, viewerId, edge);
        if (viewerId && raw.id !== viewerId && edge) {
          projected.isFollowing = !edge.isBlocked && Boolean(edge.isFollowing);
          projected.isFollower = !edge.isBlocked && Boolean(edge.isFollower);
          projected.isMutualFriend = !edge.isBlocked && Boolean(edge.isMutualFriend);
          projected.requestStatus = edge.isBlocked ? null : (edge.requestStatus ?? null);
        }
        return projected;
      });
  }

  _normalizePresenceSnapshot(data) {
    if (!data || typeof data !== 'object') return null;
    const la = data.lastActive?.toDate
      ? data.lastActive.toDate()
      : (data.lastActive ? new Date(data.lastActive) : null);
    const validLa = la && !Number.isNaN(la.getTime()) ? la : null;
    const recent = Boolean(validLa && Date.now() - validLa.getTime() < 5 * 60 * 1000);
    return { isOnline: Boolean(data.isOnline && recent), _rawOnline: Boolean(data.isOnline), lastActive: validLa };
  }

  _evalCachedPresence(cached) {
    if (!cached?.present || !cached.value) return null;
    const la = cached.value.lastActive || null;
    const recent = Boolean(la && Date.now() - la.getTime() < 5 * 60 * 1000);
    return {
      isOnline: Boolean((cached.value._rawOnline ?? cached.value.isOnline) && recent),
      lastActive: la,
    };
  }

  /**
   * Per-document presence for a bounded id list. A denied (scope) or failed
   * read is omitted, so the projection renders the target offline — never a
   * fabricated "online". Honest online = flag set AND activity within 5 min.
   */
  async _fetchPresenceMap(ids, { force = false } = {}) {
    const map = new Map();
    if (!ids.length) return map;
    const missingIds = [];
    for (const id of ids) {
      if (!force) {
        const entry = this.presenceCache.get(id);
        if (entry) {
          const ttl = entry.data?.present ? EDGE_CACHE_TTL_MS : PRESENCE_NEGATIVE_CACHE_TTL_MS;
          if (Date.now() - entry.timestamp < ttl) {
            if (entry.data?.present) {
              const evalVal = this._evalCachedPresence(entry.data);
              if (evalVal) map.set(id, evalVal);
            }
            continue;
          }
          this.presenceCache.delete(id);
        }
      }
      missingIds.push(id);
    }
    if (!missingIds.length) return map;

    const { doc, getDoc } = await import('firebase/firestore');
    await Promise.all(missingIds.map(async (id) => {
      const inflightKey = force ? `presence_force_${id}` : `presence_${id}`;
      let req = this.inflight.get(inflightKey);
      if (!req) {
        req = (async () => {
          try {
            const snap = await getDoc(doc(this.firestore, 'user_presence', id));
            if (!snap.exists()) {
              this._writeCache(this.presenceCache, id, { present: false });
              return null;
            }
            const parsed = this._normalizePresenceSnapshot(snap.data());
            this._writeCache(this.presenceCache, id, { present: true, value: parsed });
            return parsed ? { isOnline: parsed.isOnline, lastActive: parsed.lastActive } : null;
          } catch (e) {
            logger.debug('[SocialGraph] presence read skipped', { id, error: e?.message });
            return null;
          } finally {
            this.inflight.delete(inflightKey);
          }
        })();
        this.inflight.set(inflightKey, req);
      }
      const value = await req;
      if (value) map.set(id, value);
    }));
    return map;
  }

  /**
   * Public presence map for a bounded id list: `Map<uid, { isOnline, lastActive }>`.
   * This is the only sanctioned way for a surface (the inbox) to render an
   * online dot, so presence is read from the one scope-gated `user_presence`
   * doc the rules authorize — never re-derived from a different collection
   * (the messaging RTDB `status/` path is dead; N452).
   */
  async getPresenceMap(userIds, options = {}) {
    const ids = [...new Set((userIds || []).filter(Boolean))].slice(0, MAX_HYDRATE_IDS);
    if (!ids.length) return new Map();
    await this._ensureInitialized();
    return this._fetchPresenceMap(ids, { force: Boolean(options?.force) });
  }

  /**
   * Scope-checked live subscription to a single user's `user_presence/{targetUid}` doc.
   * Verifies `canReadPresence` before attaching the Firestore listener, re-evaluates
   * the 5-minute activity window every 60s, and fails closed (`null`) on denial/error.
   */
  subscribeToPresence(targetUid, viewerId, callback) {
    if (!targetUid || typeof callback !== 'function') return () => {};
    let disposed = false;
    let unsubSnapshot = null;
    let decayTimer = null;
    let latestRaw = null;

    const emitCurrent = () => {
      if (disposed || !latestRaw) return;
      const evaluated = this._evalCachedPresence({ present: true, value: latestRaw });
      if (evaluated) callback(evaluated);
    };

    (async () => {
      try {
        await this._ensureInitialized();
        if (disposed) return;

        // Scope check first so we do not open an unauthorised listener on ONLY_ME/FOLLOWERS profiles.
        if (viewerId && viewerId !== targetUid) {
          let raw = this._readCache(this.rawProfileCache, targetUid, RAW_PROFILE_CACHE_TTL_MS);
          let edgeMap = null;
          if (!raw) {
            await this.hydrateProfiles([targetUid], { viewerId });
            if (disposed) return;
            raw = this._readCache(this.rawProfileCache, targetUid, RAW_PROFILE_CACHE_TTL_MS);
          }
          edgeMap = await this.getEdgeSet(viewerId, [targetUid], { include: ['follow', 'block'], includeRequests: false }).catch(() => new Map());
          if (disposed) return;
          if (!raw || !canReadPresence(raw, targetUid, viewerId, edgeMap.get(targetUid))) {
            callback(null);
            return;
          }
        }

        const { doc, onSnapshot } = await import('firebase/firestore');
        if (disposed) return;

        const ref = doc(this.firestore, 'user_presence', targetUid);
        unsubSnapshot = onSnapshot(
          ref,
          (snap) => {
            if (disposed) return;
            if (!snap.exists()) {
              latestRaw = null;
              this._writeCache(this.presenceCache, targetUid, { present: false });
              callback(null);
              return;
            }
            const parsed = this._normalizePresenceSnapshot(snap.data());
            latestRaw = parsed;
            this._writeCache(this.presenceCache, targetUid, { present: true, value: parsed });
            callback(parsed ? { isOnline: parsed.isOnline, lastActive: parsed.lastActive } : null);
          },
          (err) => {
            if (disposed) return;
            latestRaw = null;
            logger.debug('[SocialGraph] live presence listener closed', { targetUid, error: err?.message });
            callback(null);
          }
        );

        decayTimer = unrefTimer(setInterval(emitCurrent, 60 * 1000));
      } catch (err) {
        if (!disposed) {
          logger.debug('[SocialGraph] subscribeToPresence skipped', { targetUid, error: err?.message });
          callback(null);
        }
      }
    })();

    return () => {
      disposed = true;
      if (decayTimer) clearInterval(decayTimer);
      if (typeof unsubSnapshot === 'function') {
        try { unsubSnapshot(); } catch (error) { logIgnored('src/services/socialGraphService.js:1593')(error); /* noop */ }
      }
    };
  }

  /** List a relationship kind with hydrated, viewer-projected profiles. */
  async listConnections(userId, kind, { viewerId = null, limit = DEFAULT_PAGE_SIZE, cursor = null, withPresence = false } = {}) {
    const isSafetyList = SAFETY_EDGE_KINDS.has(kind);
    const inflightKey = `listConn_${userId}_${kind}_${viewerId || 'anon'}_${limit}_${cursor?.id || ''}_${withPresence ? '1' : '0'}`;
    const existing = this.inflight.get(inflightKey);
    if (existing) return existing;

    const req = (async () => {
      try {
        // Overlap hidden-author resolution with the edge list read (deduped via inflight/cache).
        const hiddenPrefetch = viewerId && !isSafetyList
          ? this.getHiddenAuthorIds(viewerId).then(
              (set) => ({ ok: true, set }),
              (err) => ({ ok: false, err })
            )
          : null;
        const page = await this.listEdges(userId, kind, { limit, cursor });
        const { ids, hasMore, nextCursor } = page;
        // A blocked/blocked-by/muted user must not appear in the viewer's own
        // follower/following/friends list — masking hides the bio but the row still
        // leaks the account. The safety-management lists (`blocked`/`muted`/
        // `restricted`) are the exception: hiding a blocked user there would make
        // the block impossible to review or lift.
        const hiddenRes = hiddenPrefetch ? await hiddenPrefetch : null;
        if (hiddenRes && !hiddenRes.ok) throw hiddenRes.err;
        const hidden = hiddenRes ? hiddenRes.set : null;
        const visibleIds = hidden ? ids.filter((id) => id !== viewerId && !hidden.has(id)) : ids;
        const connections = await this.hydrateProfiles(visibleIds, { viewerId, withPresence: Boolean(withPresence), withCounts: true });
        return { success: true, connections, hasMore, nextCursor, count: connections.length };
      } catch (err) {
        if (String(err?.code || '').includes('permission-denied')) {
          return { success: false, permissionDenied: true, connections: [], hasMore: false, nextCursor: null, count: 0 };
        }
        throw err;
      }
    })();

    this.inflight.set(inflightKey, req);
    try {
      return await req;
    } finally {
      if (this.inflight.get(inflightKey) === req) this.inflight.delete(inflightKey);
    }
  }

  /**
   * Mutual connections (a "friend" = a mutual follow). Pages the following
   * edges, keeps the ids that follow back, then hydrates them. Bounded by
   * MUTUAL_SCAN_PAGES so cost cannot grow with an asymmetric graph.
   */
  async listMutualConnections(userId, { viewerId = null, limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    if (!userId) return { success: true, connections: [], hasMore: false, nextCursor: null, count: 0 };
    const size = Math.min(Math.max(1, Number(limit) || DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const inflightKey = `mutualConn_${userId}_${viewerId || 'anon'}_${size}_${cursor?.id || ''}`;
    const existingInflight = this.inflight.get(inflightKey);
    if (existingInflight) return existingInflight;

    const req = (async () => {
      const currentAuthUid = this.auth?.currentUser?.uid || null;
      const effectiveViewerId = viewerId || currentAuthUid;
      const canReadSafety = Boolean(effectiveViewerId && (!currentAuthUid || effectiveViewerId === currentAuthUid));
      const hiddenPromise = canReadSafety ? this.getHiddenAuthorIds(effectiveViewerId) : Promise.resolve(null);
      const sameViewerAsOwner = Boolean(effectiveViewerId && effectiveViewerId === userId);
      const mergedViewerEdges = new Map();

      const mutualIds = [];
      let pageCursor = cursor;
      let hasMore = false;
      let pages = 0;

      // Fast path on initial load: fetch first page of `following` + `followers` (up to 100)
      // in parallel. When all followers fit in that single page, mutuals are computed
      // directly in memory with zero follow-back `in` queries.
      let completeFollowerSet = null;
      let prefetchedFirstFollowing = null;
      if (!cursor) {
        try {
          const [firstFollowing, firstFollowers] = await Promise.all([
            this.listEdges(userId, 'following', { limit: size }),
            this.listEdges(userId, 'followers', { limit: 100 }),
          ]);
          prefetchedFirstFollowing = firstFollowing;
          if (!firstFollowers.hasMore) {
            completeFollowerSet = new Set(firstFollowers.ids);
          }
        } catch (err) {
          if (String(err?.code || '').includes('permission-denied')) {
            return { success: false, permissionDenied: true, connections: [], hasMore: false, nextCursor: null, count: 0 };
          }
          throw err;
        }
      }

      while (mutualIds.length < size && pages < MUTUAL_SCAN_PAGES) {
        let page;
        if (pages === 0 && prefetchedFirstFollowing) {
          page = prefetchedFirstFollowing;
          prefetchedFirstFollowing = null;
        } else {
          try {
            page = await this.listEdges(userId, 'following', { limit: size, cursor: pageCursor });
          } catch (err) {
            if (String(err?.code || '').includes('permission-denied')) {
              return { success: false, permissionDenied: true, connections: [], hasMore: false, nextCursor: null, count: 0 };
            }
            throw err;
          }
        }
        if (page.ids.length === 0) { hasMore = false; break; }

        let followBackSet = completeFollowerSet;
        if (!followBackSet) {
          try {
            await this._ensureInitialized();
            const foundKeys = await this._actorScopedIds(userId, page.ids, EDGE_ACTOR_SPECS.follow.in);
            followBackSet = new Set();
            for (const id of page.ids) {
              if (foundKeys.has(`${id}_${userId}`)) followBackSet.add(id);
            }
          } catch (err) {
            if (String(err?.code || '').includes('permission-denied')) {
              return { success: false, permissionDenied: true, connections: [], hasMore: false, nextCursor: null, count: 0 };
            }
            throw err;
          }
        }

        for (const id of page.ids) {
          const isMutual = followBackSet.has(id);
          if (sameViewerAsOwner) {
            mergedViewerEdges.set(id, {
              isFollowing: true,
              isFollower: isMutual,
              isMutualFriend: isMutual,
              isBlocking: false,
              isBlockedBy: false,
              isBlocked: false,
              isMuted: false,
              isRestricted: false,
              requestStatus: null,
            });
          }
          if (isMutual) mutualIds.push(id);
        }
        hasMore = page.hasMore;
        pageCursor = page.nextCursor;
        pages++;
        if (!page.hasMore) break;
      }
      if (!cursor && !hasMore && pages < MUTUAL_SCAN_PAGES) {
        this._writeCache(this.listCache, `friendCount_${userId}_500`, mutualIds.length);
      }
      const hidden = await hiddenPromise;
      const visibleIds = hidden ? mutualIds.filter((id) => id !== effectiveViewerId && !hidden.has(id)) : mutualIds;
      const connections = await this.hydrateProfiles(visibleIds, {
        viewerId: effectiveViewerId,
        edges: sameViewerAsOwner ? mergedViewerEdges : null,
        withCounts: true,
      });
      return { success: true, connections, hasMore, nextCursor: pageCursor, count: connections.length };
    })();

    this.inflight.set(inflightKey, req);
    try {
      return await req;
    } finally {
      if (this.inflight.get(inflightKey) === req) this.inflight.delete(inflightKey);
    }
  }

  /**
   * Mutual connections plus the server's measured total. `getMutualConnections`
   * returns only the list; this variant keeps `totalCount`/`truncated` so a
   * capped page is never rendered as the true friend count.
   */
  async getMutualConnectionsDetailed(viewerId, targetId, { limit = 20 } = {}) {
    if (!viewerId || !targetId || viewerId === targetId) {
      return { mutualFriends: [], totalCount: 0, truncated: false };
    }
    const cacheKey = `mutualDetailed_${viewerId}_${targetId}_${limit}_${this._viewerScope()}`;
    const cached = this._readCache(this.listCache, cacheKey, LIST_CACHE_TTL_MS);
    if (cached) return cached;

    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    const req = (async () => {
      // A blocked/blocked-by/muted user must never appear in the viewer's mutual
      // list — the callable and the local fallback both returned the raw set, so
      // a blocked party leaked back through the "mutual friends" surface.
      const hidden = await this.getHiddenAuthorIds(viewerId);
      const isVisible = (p) => {
        const id = p?.uid || p?.id;
        return id && id !== viewerId && !hidden.has(id);
      };
      try {
        const { callFunction, FUNCTIONS } = await import('./callableService.js');
        const data = await callFunction(FUNCTIONS.GET_MUTUAL_FRIENDS, { userId: viewerId, otherUserId: targetId });
        const mutual = (data?.mutualFriends || []).filter(isVisible);
        const truncated = data?.truncated === true;
        // Empty successful results are authoritative; do not issue a duplicate
        // client-side query after the callable has completed.
        const out = {
          mutualFriends: mutual,
          totalCount: truncated
            ? Math.max(Number(data?.totalCount) || 0, mutual.length)
            : mutual.length,
          truncated,
        };
        this._writeCache(this.listCache, cacheKey, out);
        return out;
      } catch (err) {
        // An authorization denial must never fall through to a local read.
        if (err?.code === 'functions/permission-denied' || err?.code === 'permission-denied') throw err;
        logger.debug('[SocialGraph] mutual fallback', { error: err?.message });
      }
      const [a, b] = await Promise.all([
        this.listEdges(viewerId, 'following', { limit: 50 }),
        this.listEdges(targetId, 'following', { limit: 50 }),
      ]);
      const bSet = new Set(b.ids);
      const mutualIds = a.ids.filter((id) => bSet.has(id) && id !== viewerId && !hidden.has(id));
      const page = mutualIds.slice(0, limit);
      const mutualFriends = await this.hydrateProfiles(page, { viewerId, withCounts: true });
      const out = {
        mutualFriends,
        totalCount: mutualIds.length,
        truncated: mutualIds.length > mutualFriends.length || a.hasMore === true || b.hasMore === true,
      };
      this._writeCache(this.listCache, cacheKey, out);
      return out;
    })();

    this.inflight.set(cacheKey, req);
    try {
      return await req;
    } finally {
      if (this.inflight.get(cacheKey) === req) this.inflight.delete(cacheKey);
    }
  }

  /** Mutual connections, server-authoritative when the callable is available. */
  async getMutualConnections(viewerId, targetId, options = {}) {
    const { mutualFriends } = await this.getMutualConnectionsDetailed(viewerId, targetId, options);
    return mutualFriends;
  }

  /**
   * Ids whose content/suggestions the viewer must never see: users the viewer
   * blocked, users who blocked the viewer (reverse block — otherwise a blocker
   * leaks back into the viewer's surfaces), and users the viewer muted. Read
   * through the spine's bounded, rules-provable edge lists. A failed safety
   * read rejects so callers can withhold the surface rather than leak rows.
   */
  async getHiddenAuthorIds(userId) {
    if (!userId) return new Set();
    return trackLoadSpan(
      { category: 'firestore', label: 'Safety graph check', detail: 'blocks + mutes' },
      async (span) => {
        const cacheKey = `hidden_${userId}`;
        const currentAuthUid = this.auth?.currentUser?.uid
          || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid : null)
          || null;

        if (currentAuthUid === userId) {
          const warmSafety = readWarmSafetyGraph(userId);
          if (warmSafety) {
            const warmSet = new Set([
              ...(Array.isArray(warmSafety.blockedIds) ? warmSafety.blockedIds : []),
              ...(Array.isArray(warmSafety.blockedByIds) ? warmSafety.blockedByIds : []),
              ...(Array.isArray(warmSafety.mutedIds) ? warmSafety.mutedIds : []),
              ...(Array.isArray(warmSafety.restrictedIds) ? warmSafety.restrictedIds : []),
            ]);
            this._writeCache(this.listCache, cacheKey, [...warmSet]);
            span?.setOutcome?.('hit');
            return warmSet;
          }
        }

        const cached = this._readCache(this.listCache, cacheKey, LIST_CACHE_TTL_MS);
        if (cached) {
          span?.setOutcome?.('hit');
          return new Set(cached);
        }

        const existingInflight = this.inflight.get(cacheKey);
        if (existingInflight) {
          span?.setOutcome?.('coalesced');
          return existingInflight;
        }

        const req = (async () => {
          try {
            const [blocked, blockedBy, muted, restricted] = await Promise.all([
              this._collectEdgesBounded(userId, 'blocked', 5000),
              this._collectEdgesBounded(userId, 'blocked_by', 5000),
              this._collectEdgesBounded(userId, 'muted', 5000),
              this._collectEdgesBounded(userId, 'restricted', 5000),
            ]);
            if (!blocked.complete || !blockedBy.complete || !muted.complete || !restricted.complete) {
              throw new Error('Safety relationship list exceeded the bounded scan limit; results withheld');
            }
            this._writeCache(this.actorEdgeSetCache, `blocks:blockerId:${userId}:`, new Set(blocked.ids), 250);
            this._writeCache(this.actorEdgeSetCache, `blocks:blockedId:${userId}:`, new Set(blockedBy.ids), 250);
            this._writeCache(this.actorEdgeSetCache, `mutes:muterId:${userId}:`, new Set(muted.ids), 250);
            this._writeCache(this.actorEdgeSetCache, `restricts:restricterId:${userId}:`, new Set(restricted.ids), 250);
            const resolvedAuthUid = this.auth?.currentUser?.uid
              || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid : null)
              || null;
            if (!resolvedAuthUid || resolvedAuthUid === userId) {
              writeWarmSafetyGraph(userId, {
                blockedIds: blocked.ids,
                blockedByIds: blockedBy.ids,
                mutedIds: muted.ids,
                restrictedIds: restricted.ids,
              });
            }
            const hiddenSet = new Set([...blocked.ids, ...blockedBy.ids, ...muted.ids, ...restricted.ids]);
            this._writeCache(this.listCache, cacheKey, [...hiddenSet]);
            return hiddenSet;
          } catch (err) {
            err.hiddenAuthorsUnavailable = true;
            logger.error('[SocialGraph] hidden-author read failed; withholding content', { error: err?.message });
            throw err;
          } finally {
            this.inflight.delete(cacheKey);
          }
        })();

        this.inflight.set(cacheKey, req);
        return req;
      }
    );
  }

  /**
   * Ids blocked in either direction, paged to exhaustion. The inbox and the
   * request queues must not stop hiding at the first 100/500 edges.
   */
  async getBlockedPairIds(userId, { maxEdges = 5000 } = {}) {
    if (!userId) return new Set();
    const cacheKey = `blocked_pairs_${userId}`;
    const cached = this._readCache(this.listCache, cacheKey, LIST_CACHE_TTL_MS);
    if (cached) return new Set(cached);
    const [blocked, blockedBy] = await Promise.all([
      this._collectEdgesBounded(userId, 'blocked', maxEdges),
      this._collectEdgesBounded(userId, 'blocked_by', maxEdges),
    ]);
    if (!blocked.complete || !blockedBy.complete) {
      throw new Error('Blocked relationship list exceeded the bounded scan limit; results withheld');
    }
    const ids = [...new Set([...blocked.ids, ...blockedBy.ids])];
    this._writeCache(this.listCache, cacheKey, ids);
    return new Set(ids);
  }

  /**
   * Collect a cursor-paged relationship list up to a hard cap. A full final
   * page is followed by a one-row probe so exact-cap and truncated lists differ.
   */
  async _collectEdgesBounded(userId, kind, maxEdges) {
    const cap = Math.max(1, Math.min(Number(maxEdges) || 1, 5000));
    const ids = [];
    let cursor = null;
    while (true) {
      const remaining = cap - ids.length;
      const page = await this.listEdges(userId, kind, {
        limit: remaining > 0 ? Math.min(MAX_PAGE_SIZE, remaining) : 1,
        cursor,
      });
      if (remaining <= 0) return { ids, complete: page.ids.length === 0 };
      ids.push(...page.ids);
      if (!page.hasMore) return { ids, complete: true };
      if (!page.nextCursor) return { ids, complete: false };
      cursor = page.nextCursor;
    }
  }

  /** Friend suggestions, server-authoritative when the callable is available.
   *  Blocked/blocked-by/muted users, already-followed users, and users with a
   *  pending outgoing follow request are excluded from all paths. */
  async getSuggestions(userId, { limit = 20 } = {}) {
    if (!userId) return [];
    // A blocked, blocked-by or muted user must never be suggested — plus avoid
    // suggesting users the viewer already follows or has already requested.
    const [hidden, mine, pendingReqSnap, pendingFriendSnap] = await Promise.all([
      this.getHiddenAuthorIds(userId),
      // Exclude the viewer's whole followed set (bounded), not the first 300
      // rows. An incomplete scan must not be presented as a complete exclusion.
      this._collectEdgesBounded(userId, 'following', 5000).catch(() => ({ ids: [], complete: false })),
      (async () => {
        try {
          await this._ensureInitialized();
          const { collection: col, query: qFn, where: wFn, getDocs: gDocs, limit: fLim } = await import('firebase/firestore');
          return await gDocs(qFn(col(this.firestore, 'follow_requests'), wFn('fromUserId', '==', userId), fLim(100)));
        } catch {
          return null;
        }
      })(),
      (async () => {
        try {
          await this._ensureInitialized();
          const { collection: col, query: qFn, where: wFn, getDocs: gDocs, limit: fLim } = await import('firebase/firestore');
          return await gDocs(qFn(col(this.firestore, 'friend_requests'), wFn('fromUserId', '==', userId), fLim(100)));
        } catch {
          return null;
        }
      })(),
    ]);
    const mySet = new Set(mine?.ids || []);
    if (mine && mine.complete === false) {
      logger.warn('[SocialGraph] following exclusion scan incomplete; suggestions withheld', { userId });
      return [];
    }
    const pendingSet = new Set();
    for (const snap of [pendingReqSnap, pendingFriendSnap]) {
      if (!snap) continue;
      snap.forEach((d) => {
        const data = d.data() || {};
        if (data.status === 'pending' && data.toUserId) pendingSet.add(data.toUserId);
      });
    }
    const isHidden = (id) => !id || id === userId || hidden.has(id);
    const isExcluded = (id) => isHidden(id) || mySet.has(id) || pendingSet.has(id);

    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const data = await callFunction(FUNCTIONS.GENERATE_FRIEND_RECOMMENDATIONS, { userId, limit });
      const recs = data?.recommendations || [];
      if (recs.length > 0) {
        const ids = recs.map((r) => r.userId || r.id || r.uid).filter((id) => !isExcluded(id)).slice(0, limit);
        return ids.length ? await this.hydrateProfiles(ids, { viewerId: userId, withCounts: true }) : [];
      }
    } catch (err) {
      logger.debug('[SocialGraph] suggestions fallback', { error: err?.message });
    }
    // Bounded fallback: friends-of-friends sampled from a capped following list.
    let top = [];
    if ((mine?.ids || []).length > 0) {
      const sample = mine.ids.slice(0, 10);
      // Pre-check each sampled peer's `followingList` scope so we never issue a
      // `follows` list query against an ONLY_ME/CONNECTIONS profile and hit permission-denied.
      let readableSample = sample;
      try {
        const { collection: col, query: qFn, where: wFn, getDocs: gDocs, documentId: dId, limit: fLim } = await import('firebase/firestore');
        const [peerSnap, edgeMap] = await Promise.all([
          gDocs(qFn(col(this.firestore, 'users'), wFn(dId(), 'in', sample), fLim(sample.length))),
          this.getEdgeSet(userId, sample, { include: ['follow'], includeRequests: false }).catch(() => new Map()),
        ]);
        const allowedSet = new Set();
        peerSnap.forEach((d) => {
          const pData = d.data() || {};
          const scope = String(pData.privacy?.followingList || 'EVERYONE').toUpperCase();
          const edge = edgeMap.get(d.id);
          const isFollower = Boolean(edge?.isFollowing);
          const isConnection = Boolean(edge?.isMutualFriend);
          if (pData.isPrivate === true && !isFollower && !isConnection) return;
          if (scope === 'EVERYONE' || (scope === 'FOLLOWERS' && (isFollower || isConnection)) || (scope === 'CONNECTIONS' && isConnection)) {
            allowedSet.add(d.id);
          }
        });
        readableSample = sample.filter((fid) => allowedSet.has(fid));
      } catch (e) {
        logger.debug('[SocialGraph] peer scope filter skipped in suggestions', { error: e?.message });
      }
      const candidateCounts = new Map();
      const pages = readableSample.length > 0
        ? await Promise.allSettled(readableSample.map((fid) => this.listEdges(fid, 'following', { limit: 30 })))
        : [];
      for (const res of pages) {
        if (res.status !== 'fulfilled' || !Array.isArray(res.value?.ids)) continue;
        for (const candId of res.value.ids) {
          if (isExcluded(candId)) continue;
          candidateCounts.set(candId, (candidateCounts.get(candId) || 0) + 1);
        }
      }
      top = [...candidateCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map((e) => e[0]);
    }
    if (top.length > 0) {
      return this.hydrateProfiles(top, { viewerId: userId, withCounts: true });
    }

    // Sparse-graph discovery fallback so Discover never renders empty for new
    // accounts. Order by follower count first, then createdAt / bounded scan
    // if fewer than `limit` eligible users were found (handles uncounted docs).
    await this._ensureInitialized();
    const { collection, query, orderBy, limit: firestoreLimit, getDocs } = await import('firebase/firestore');
    const fetchCap = Math.min(Math.max(limit * 2, 20), 40);
    const collectDocs = [];
    const seenFallbackIds = new Set();
    const pushEligible = (docs = []) => {
      for (const d of docs) {
        if (!d?.id || seenFallbackIds.has(d.id) || isExcluded(d.id)) continue;
        const status = String(d.data()?.accountStatus || 'active').toLowerCase();
        if (status === 'banned' || status === 'deleted' || status === 'suspended') continue;
        seenFallbackIds.add(d.id);
        collectDocs.push(d.id);
        if (collectDocs.length >= limit) break;
      }
    };

    try {
      const snap = await getDocs(
        query(collection(this.firestore, 'users'), orderBy('followerCount', 'desc'), firestoreLimit(fetchCap))
      );
      pushEligible(snap.docs);
    } catch (err) {
      logger.debug('[SocialGraph] follower-ranked discovery unavailable; falling back to recent users', {
        error: err?.message,
      });
    }

    if (collectDocs.length < limit) {
      try {
        const recentSnap = await getDocs(
          query(collection(this.firestore, 'users'), orderBy('createdAt', 'desc'), firestoreLimit(fetchCap))
        );
        pushEligible(recentSnap.docs);
      } catch (err) {
        logger.debug('[SocialGraph] createdAt discovery fallback unavailable; using directory scan', {
          error: err?.message,
        });
      }
    }

    if (collectDocs.length < limit) {
      const scanSnap = await getDocs(
        query(collection(this.firestore, 'users'), firestoreLimit(fetchCap))
      ).catch(() => ({ docs: [] }));
      pushEligible(scanSnap.docs);
    }

    return collectDocs.length ? this.hydrateProfiles(collectDocs, { viewerId: userId, withCounts: true }) : [];
  }

  /**
   * Authoritative friend count: prefers server-maintained `users/{uid}.friendCount`
   * (O(1)) and falls back to bounded mutual-follow intersection when absent.
   * Returns null on error so callers stay fail-closed.
   */
  async getFriendCount(userId, { maxEdges = 500, preloadedFriendCount = undefined } = {}) {
    if (!userId) return null;
    const cap = Math.max(1, Math.min(Number(maxEdges) || 500, 5000));
    const cacheKey = `friendCount_${userId}_${cap}`;
    const cached = this._readCache(this.listCache, cacheKey, FRIEND_COUNT_TTL_MS);
    if (typeof cached === 'number') return cached;

    if (typeof preloadedFriendCount === 'number' && Number.isFinite(preloadedFriendCount) && preloadedFriendCount > 0) {
      const count = Math.max(0, preloadedFriendCount);
      this._writeCache(this.listCache, cacheKey, count);
      return count;
    }

    const rawCachedEntry = this.rawProfileCache.get(userId)?.data;
    const rawCached = this.rawProfileCache.get(userId)?.data?.friendCount;
    const rawCachedHasEdges = Boolean(
      rawCachedEntry &&
      (Number(rawCachedEntry.followerCount ?? rawCachedEntry.followersCount ?? 0) > 0 &&
        Number(rawCachedEntry.followingCount ?? 0) > 0)
    );
    if (typeof rawCached === 'number' && Number.isFinite(rawCached) && (rawCached > 0 || (rawCachedEntry && !rawCachedHasEdges))) {
      const count = Math.max(0, rawCached);
      this._writeCache(this.listCache, cacheKey, count);
      return count;
    }

    const existingInflight = this.inflight.get(cacheKey);
    if (existingInflight) return existingInflight;

    const req = (async () => {
      try {
        await this._ensureInitialized();
        const { doc, getDoc, collection, query, where, getCountFromServer } = await import('firebase/firestore');
        let userData = rawCachedEntry || null;
        if (!userData && typeof doc === 'function' && typeof getDoc === 'function') {
          const userSnap = await getDoc(doc(this.firestore, 'users', userId)).catch(() => null);
          userData = userSnap?.exists?.() ? userSnap.data() : null;
          const rawField = userSnap?.exists?.() ? userSnap.data()?.friendCount : null;
          const hasPossibleMutuals = Boolean(
            userData &&
            Number(userData.followerCount ?? userData.followersCount ?? 0) > 0 &&
            Number(userData.followingCount ?? 0) > 0
          );
          if (typeof rawField === 'number' && Number.isFinite(rawField) && (rawField > 0 || !hasPossibleMutuals)) {
            const count = Math.max(0, rawField);
            this._writeCache(this.listCache, cacheKey, count);
            return count;
          }
        }

        // For the viewer's own account, friend_pairs supports O(1) aggregate count()
        // before falling back to bounded follow intersection when unbackfilled.
        if (this._viewerScope() === userId && typeof getCountFromServer === 'function' && typeof collection === 'function') {
          try {
            const fpSnap = await getCountFromServer(
              query(collection(this.firestore, 'friend_pairs'), where('participants', 'array-contains', userId))
            );
            const pairCount = fpSnap?.data?.()?.count;
            if (typeof pairCount === 'number' && Number.isFinite(pairCount) && pairCount > 0) {
              this._writeCache(this.listCache, cacheKey, pairCount);
              return pairCount;
            }
          } catch (error) { logIgnored('src/services/socialGraphService.js:2130')(error); /* fall through to bounded mutual edge scan */ }
        }

        const [following, followers] = await Promise.all([
          this._collectEdgesBounded(userId, 'following', cap),
          this._collectEdgesBounded(userId, 'followers', cap),
        ]);
        // Never render a partial intersection as a total.
        if (!following.complete || !followers.complete) {
          const fallbackField = Number(userData?.friendCount);
          if (Number.isFinite(fallbackField) && fallbackField >= 0) {
            return fallbackField;
          }
          return null;
        }
        const followerSet = new Set(followers.ids);
        let count = 0;
        for (const id of following.ids) {
          if (followerSet.has(id)) count += 1;
        }
        this._writeCache(this.listCache, cacheKey, count);
        return count;
      } catch (err) {
        logger.warn('[SocialGraph] getFriendCount failed', { userId, error: err?.message });
        return null;
      } finally {
        this.inflight.delete(cacheKey);
      }
    })();

    this.inflight.set(cacheKey, req);
    return req;
  }

  /** Graph summary for a profile header: counts plus the viewer's edge. */
  async getSummary(userId, viewerId = null) {
    if (!userId) return null;
    await this._ensureInitialized();
    const { doc, getDoc } = await import('firebase/firestore');
    const [profileSnap, edge] = await Promise.all([
      getDoc(doc(this.firestore, 'users', userId)),
      viewerId ? this.getRelationship(viewerId, userId) : Promise.resolve(emptyEdge(userId)),
    ]);
    const data = profileSnap.exists() ? { ...profileSnap.data() } : {};
    await countersManager.apply({
      data,
      docPath: `users/${userId}`,
      fields: ['followerCount', 'followingCount'],
      scope: 'top',
    }).catch(() => data);
    return {
      userId,
      followerCount: resolveCount(data.followerCount, data.followersCount),
      followingCount: resolveCount(data.followingCount),
      // `friendCount` is server-maintained on `users/{uid}` when backfilled;
      // keep `unknownNumber` so absent counts fail closed to '—'.
      friendCount: unknownNumber(data.friendCount),
      edge,
    };
  }
}

export const socialGraphService = new SocialGraphService();

export function getSocialGraphService() {
  return socialGraphService;
}

export default socialGraphService;
