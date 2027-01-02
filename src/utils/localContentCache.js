import { logger as __log } from './Logger.js';
import { logIgnored } from './logIgnored.js';
import { isMessageExpired } from './messageExpiry.js';
import { DEFAULT_PROFILE_PRIVACY, VISIBILITY_SCOPES } from '../config/profileContracts.js';
/**
 * Device-local content caches.
 *
 * `CreatePost` publishes optimistically: it writes the new post to
 * `localStorage['arvdoul_local_posts']` and dispatches
 * `arvdoul:new_post_published` before the Firestore write completes, and
 * `HomeScreen`/`feedService`/`profileStore` merge that list back into the feed
 * on load. CommentsDrawer does the same with `arvdoul_local_comments_<postId>`.
 *
 * These keys are NOT uid-scoped, so without an explicit purge on sign-out or
 * account switch the next account on a shared device sees the previous
 * account's posts. `purgeDeviceLocalContent` is the single place that removes
 * them; call it from the auth session reset (see `AuthContext.clearSessionStores`).
 */

import { openDB, deleteDB } from 'idb';

export const LOCAL_POSTS_KEY = 'arvdoul_local_posts';
export const LOCAL_COMMENTS_PREFIX = 'arvdoul_local_comments_';
export const LOCAL_LIKES_KEY = 'arvdoul_user_likes';
export const LOCAL_FEED_WARM_PREFIX = 'arvdoul_feed_warm_';
export const LOCAL_PROFILE_WARM_PREFIX = 'arvdoul_profile_warm_';
export const LOCAL_SPARKS_WARM_PREFIX = 'arvdoul_sparks_warm_';
export const LOCAL_STORIES_WARM_PREFIX = 'arvdoul_stories_warm_';
export const LOCAL_CONVS_WARM_PREFIX = 'arvdoul_convs_warm_';
export const LOCAL_MSGS_WARM_PREFIX = 'arvdoul_msgs_warm_';
export const LOCAL_NOTIFS_WARM_PREFIX = 'arvdoul_notifs_warm_';
export const LOCAL_CONNECTIONS_WARM_PREFIX = 'arvdoul_conns_warm_';
export const LOCAL_SETTINGS_WARM_PREFIX = 'arvdoul_settings_warm_';
export const LOCAL_ADMIN_WARM_PREFIX = 'arvdoul_admin_warm_';
export const LOCAL_GRAPH_WARM_PREFIX = 'arvdoul_graph_warm_';
export const LOCAL_ANALYTICS_WARM_PREFIX = 'arvdoul_analytics_warm_';
export const LOCAL_NAV_BADGES_WARM_PREFIX = 'arvdoul_nav_badges_warm_';
export const LOCAL_PUBLIC_PROFILE_WARM_PREFIX = 'arvdoul_pub_profile_warm_';
export const LOCAL_PROFILE_POSTS_WARM_PREFIX = 'arvdoul_profile_posts_warm_';
export const LOCAL_COMMENTS_WARM_PREFIX = 'arvdoul_comments_warm_';
export const LOCAL_CALLS_WARM_PREFIX = 'arvdoul_calls_warm_';
export const LOCAL_COMMUNITY_WARM_PREFIX = 'arvdoul_community_warm_';
export const LOCAL_COMMUNITIES_WARM_PREFIX = 'arvdoul_communities_warm_';
export const LOCAL_EVENT_WARM_PREFIX = 'arvdoul_event_warm_';
export const LOCAL_EVENTS_WARM_PREFIX = 'arvdoul_events_warm_';
export const LOCAL_RELATIONSHIP_WARM_PREFIX = 'arvdoul_relationship_warm_';
export const LOCAL_ECONOMY_WARM_PREFIX = 'arvdoul_economy_warm_';
export const LOCAL_SEARCH_WARM_PREFIX = 'arvdoul_search_warm_';
export const LOCAL_SAVED_WARM_PREFIX = 'arvdoul_saved_warm_';
export const LOCAL_MARKETPLACE_WARM_PREFIX = 'arvdoul_marketplace_warm_';
export const LOCAL_SPACES_WARM_PREFIX = 'arvdoul_spaces_warm_';

const CREATE_POST_DB_NAME = 'arvdoul_create_post_v6';
const CREATE_POST_DB_VERSION = 5;
const LEGACY_UPLOAD_QUEUE_DB = 'arvdoul_upload_queue';
const CREATE_POST_STORES_TO_SCRUB = [
  'drafts',
  'offline_queue',
  'draft_versions',
  'templates',
  'media_upload_queue',
  'media_blobs',
  'blob_hashes',
];

const WARM_TTL_MS = 24 * 60 * 60 * 1000;
const SHORT_WARM_TTL_MS = 6 * 60 * 60 * 1000;
const COMMUNITY_WARM_TTL_MS = 10 * 60 * 1000;
const EVENT_WARM_TTL_MS = 10 * 60 * 1000;
const RELATIONSHIP_WARM_TTL_MS = 60 * 1000;
const ECONOMY_WARM_TTL_MS = 2 * 60 * 1000;
const SEARCH_WARM_TTL_MS = 10 * 60 * 1000;
const SAVED_WARM_TTL_MS = 5 * 60 * 1000;
const MARKETPLACE_WARM_TTL_MS = 5 * 60 * 1000;
const SPACES_WARM_TTL_MS = 2 * 60 * 1000;
const SAFETY_GRAPH_WARM_TTL_MS = 15 * 60 * 1000;
const ANALYTICS_WARM_TTL_MS = 3 * 60 * 1000;
const WARM_CACHE_SCHEMA_VERSION = 3;
const COMMENTS_STORE_KEY = 'arvdoul_comments_store_v63';
const COMMENT_DRAFT_PREFIX = 'arvdoul_comment_draft';
const COMMENTS_OFFLINE_DB_NAME = 'arvdoul_comments_offline_v63';
const FEED_CACHE_DB_NAME = 'ArvdoulFeedCache';

function isQuotaError(err) {
  if (!err) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.code === 22 ||
    err.code === 1014 ||
    String(err.message || '').toLowerCase().includes('quota')
  );
}

/**
 * Automatically sweeps expired, corrupt, outdated-schema, and LRU-overflowing
 * warm cache entries from localStorage so caches stay bounded and never stall.
 */
export function sweepStaleWarmCaches({
  currentUid = null,
  maxMessagesThreads = 12,
  maxWarmFeeds = 6,
  maxWarmProfiles = 4,
  maxTotalBytes = 2_400_000,
  aggressive = false,
} = {}) {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  const storage = window.localStorage;
  const now = Date.now();
  let removed = 0;

  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (k) keys.push(k);
  }

  const msgEntries = [];
  const feedEntries = [];
  const profileEntries = [];
  const otherWarmEntries = [];

  for (const key of keys) {
    if (key === LOCAL_POSTS_KEY) {
      try {
        const list = JSON.parse(storage.getItem(key) || '[]');
        if (!Array.isArray(list)) {
          storage.removeItem(key);
          removed += 1;
        } else {
          const fresh = list.filter((p) => {
            if (!p || !p.id) return false;
            const ts = p.createdAt ? new Date(p.createdAt).getTime() : 0;
            return !ts || (now - ts) < 48 * 60 * 60 * 1000;
          });
          if (fresh.length === 0) {
            storage.removeItem(key);
            removed += 1;
          } else if (fresh.length !== list.length) {
            storage.setItem(key, JSON.stringify(fresh.slice(0, 20)));
          }
        }
      } catch {
        storage.removeItem(key);
        removed += 1;
      }
      continue;
    }

    if (key.startsWith(LOCAL_COMMENTS_PREFIX)) {
      try {
        const list = JSON.parse(storage.getItem(key) || '[]');
        if (!Array.isArray(list) || list.length === 0) {
          storage.removeItem(key);
          removed += 1;
        } else {
          const fresh = list.filter((c) => {
            const ts = c?.createdAt ? new Date(c.createdAt).getTime() : 0;
            return !ts || (now - ts) < 7 * 24 * 60 * 60 * 1000;
          });
          if (fresh.length === 0) {
            storage.removeItem(key);
            removed += 1;
          } else if (fresh.length !== list.length) {
            storage.setItem(key, JSON.stringify(fresh.slice(0, 50)));
          }
        }
      } catch {
        storage.removeItem(key);
        removed += 1;
      }
      continue;
    }

    const isWarm =
      key.startsWith(LOCAL_FEED_WARM_PREFIX) ||
      key.startsWith(LOCAL_PROFILE_WARM_PREFIX) ||
      key.startsWith(LOCAL_SPARKS_WARM_PREFIX) ||
      key.startsWith(LOCAL_STORIES_WARM_PREFIX) ||
      key.startsWith(LOCAL_CONVS_WARM_PREFIX) ||
      key.startsWith(LOCAL_MSGS_WARM_PREFIX) ||
      key.startsWith(LOCAL_NOTIFS_WARM_PREFIX) ||
      key.startsWith(LOCAL_CONNECTIONS_WARM_PREFIX) ||
      key.startsWith(LOCAL_ADMIN_WARM_PREFIX) ||
      key.startsWith(LOCAL_ANALYTICS_WARM_PREFIX) ||
      key.startsWith(LOCAL_NAV_BADGES_WARM_PREFIX) ||
      key.startsWith(LOCAL_PUBLIC_PROFILE_WARM_PREFIX) ||
      key.startsWith(LOCAL_PROFILE_POSTS_WARM_PREFIX) ||
      key.startsWith(LOCAL_COMMENTS_WARM_PREFIX) ||
      key.startsWith(LOCAL_SETTINGS_WARM_PREFIX) ||
      key.startsWith(LOCAL_GRAPH_WARM_PREFIX) ||
      key.startsWith(LOCAL_CALLS_WARM_PREFIX) ||
      key.startsWith(LOCAL_COMMUNITY_WARM_PREFIX) ||
      key.startsWith(LOCAL_COMMUNITIES_WARM_PREFIX) ||
      key.startsWith(LOCAL_EVENT_WARM_PREFIX) ||
      key.startsWith(LOCAL_EVENTS_WARM_PREFIX) ||
      key.startsWith(LOCAL_RELATIONSHIP_WARM_PREFIX) ||
      key.startsWith(LOCAL_ECONOMY_WARM_PREFIX) ||
      key.startsWith(LOCAL_SEARCH_WARM_PREFIX) ||
      key.startsWith(LOCAL_SAVED_WARM_PREFIX) ||
      key.startsWith(LOCAL_MARKETPLACE_WARM_PREFIX) ||
      key.startsWith(LOCAL_SPACES_WARM_PREFIX);

    if (!isWarm) continue;

    // When the signed-in user switches accounts, proactively drop the old
    // account's user-scoped warm caches while keeping the active user's warm data.
    if (
      currentUid &&
      (key.startsWith(LOCAL_FEED_WARM_PREFIX) ||
        key.startsWith(LOCAL_SPARKS_WARM_PREFIX) ||
        key.startsWith(LOCAL_STORIES_WARM_PREFIX) ||
        key.startsWith(LOCAL_CONVS_WARM_PREFIX) ||
        key.startsWith(LOCAL_MSGS_WARM_PREFIX) ||
        key.startsWith(LOCAL_NOTIFS_WARM_PREFIX) ||
        key.startsWith(LOCAL_CONNECTIONS_WARM_PREFIX) ||
        key.startsWith(LOCAL_ADMIN_WARM_PREFIX) ||
        key.startsWith(LOCAL_ANALYTICS_WARM_PREFIX) ||
        key.startsWith(LOCAL_NAV_BADGES_WARM_PREFIX) ||
        key.startsWith(LOCAL_PUBLIC_PROFILE_WARM_PREFIX) ||
        key.startsWith(LOCAL_PROFILE_POSTS_WARM_PREFIX) ||
        key.startsWith(LOCAL_COMMENTS_WARM_PREFIX) ||
        key.startsWith(LOCAL_SETTINGS_WARM_PREFIX) ||
        key.startsWith(LOCAL_GRAPH_WARM_PREFIX) ||
        key.startsWith(LOCAL_CALLS_WARM_PREFIX) ||
        key.startsWith(LOCAL_COMMUNITY_WARM_PREFIX) ||
        key.startsWith(LOCAL_COMMUNITIES_WARM_PREFIX) ||
        key.startsWith(LOCAL_EVENT_WARM_PREFIX) ||
        key.startsWith(LOCAL_EVENTS_WARM_PREFIX) ||
        key.startsWith(LOCAL_RELATIONSHIP_WARM_PREFIX) ||
        key.startsWith(LOCAL_ECONOMY_WARM_PREFIX) ||
        key.startsWith(LOCAL_SEARCH_WARM_PREFIX) ||
        key.startsWith(LOCAL_SAVED_WARM_PREFIX) ||
        key.startsWith(LOCAL_MARKETPLACE_WARM_PREFIX) ||
        key.startsWith(LOCAL_SPACES_WARM_PREFIX)) &&
      !key.endsWith(`_${currentUid}`) &&
      !key.includes(`_${currentUid}_`) &&
      !key.startsWith(`${LOCAL_PUBLIC_PROFILE_WARM_PREFIX}${currentUid}_`) &&
      !key.startsWith(`${LOCAL_PROFILE_POSTS_WARM_PREFIX}${currentUid}_`)
    ) {
      storage.removeItem(key);
      removed += 1;
      continue;
    }

    try {
      const raw = storage.getItem(key) || 'null';
      const parsed = JSON.parse(raw);
      const ttl = (key.startsWith(LOCAL_PROFILE_WARM_PREFIX) || key.startsWith(LOCAL_FEED_WARM_PREFIX) || key.startsWith(LOCAL_SETTINGS_WARM_PREFIX))
        ? WARM_TTL_MS
        : key.startsWith(LOCAL_COMMUNITY_WARM_PREFIX) || key.startsWith(LOCAL_COMMUNITIES_WARM_PREFIX)
          ? COMMUNITY_WARM_TTL_MS
          : key.startsWith(LOCAL_EVENT_WARM_PREFIX) || key.startsWith(LOCAL_EVENTS_WARM_PREFIX)
            ? EVENT_WARM_TTL_MS
            : key.startsWith(LOCAL_RELATIONSHIP_WARM_PREFIX)
              ? RELATIONSHIP_WARM_TTL_MS
              : key.startsWith(LOCAL_ECONOMY_WARM_PREFIX)
                ? ECONOMY_WARM_TTL_MS
                : key.startsWith(LOCAL_SEARCH_WARM_PREFIX)
                  ? SEARCH_WARM_TTL_MS
                  : key.startsWith(LOCAL_SAVED_WARM_PREFIX)
                    ? SAVED_WARM_TTL_MS
                    : key.startsWith(LOCAL_MARKETPLACE_WARM_PREFIX)
                      ? MARKETPLACE_WARM_TTL_MS
                      : key.startsWith(LOCAL_SPACES_WARM_PREFIX)
                        ? SPACES_WARM_TTL_MS
                        : (key.startsWith(LOCAL_ANALYTICS_WARM_PREFIX) ? ANALYTICS_WARM_TTL_MS : SHORT_WARM_TTL_MS);
      const ts = Number(parsed?.ts) || 0;
      const schemaOld = parsed?.v != null && parsed.v < WARM_CACHE_SCHEMA_VERSION;
      if (!parsed || typeof parsed !== 'object' || !ts || (now - ts) > ttl || schemaOld) {
        storage.removeItem(key);
        removed += 1;
        continue;
      }

      const bytes = raw.length * 2;
      if (key.startsWith(LOCAL_MSGS_WARM_PREFIX)) msgEntries.push({ key, ts, bytes });
      else if (key.startsWith(LOCAL_FEED_WARM_PREFIX)) feedEntries.push({ key, ts, bytes });
      else if (key.startsWith(LOCAL_PROFILE_WARM_PREFIX)) profileEntries.push({ key, ts, bytes });
      else otherWarmEntries.push({ key, ts, bytes });
    } catch {
      storage.removeItem(key);
      removed += 1;
    }
  }

  const pruneLRU = (entries, maxKeep) => {
    if (entries.length <= maxKeep) return;
    entries.sort((a, b) => a.ts - b.ts);
    const dropCount = entries.length - maxKeep;
    for (let i = 0; i < dropCount; i += 1) {
      storage.removeItem(entries[i].key);
      entries[i].dropped = true;
      removed += 1;
    }
  };

  pruneLRU(msgEntries, aggressive ? 4 : maxMessagesThreads);
  pruneLRU(feedEntries, aggressive ? 2 : maxWarmFeeds);
  pruneLRU(profileEntries, aggressive ? 1 : maxWarmProfiles);

  if (aggressive) {
    for (const entry of otherWarmEntries) {
      if (
        entry.key.startsWith(LOCAL_SPARKS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_STORIES_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_CONNECTIONS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_NOTIFS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_ANALYTICS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_PUBLIC_PROFILE_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_PROFILE_POSTS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_COMMENTS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_COMMUNITY_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_COMMUNITIES_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_EVENT_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_EVENTS_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_SEARCH_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_SAVED_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_MARKETPLACE_WARM_PREFIX) ||
        entry.key.startsWith(LOCAL_SPACES_WARM_PREFIX)
      ) {
        storage.removeItem(entry.key);
        entry.dropped = true;
        removed += 1;
      }
    }
  }

  // Smart byte-budget cap: if remaining warm cache still exceeds maxTotalBytes,
  // evict oldest entries first while keeping active user's feeds/profile longest.
  const remaining = [...msgEntries, ...otherWarmEntries, ...feedEntries, ...profileEntries]
    .filter((e) => !e.dropped);
  let totalBytes = remaining.reduce((sum, e) => sum + (e.bytes || 0), 0);
  if (totalBytes > maxTotalBytes) {
    remaining.sort((a, b) => a.ts - b.ts);
    for (const entry of remaining) {
      if (totalBytes <= maxTotalBytes) break;
      storage.removeItem(entry.key);
      totalBytes -= entry.bytes || 0;
      removed += 1;
    }
  }

  return removed;
}

function readWarmJson(key, maxAgeMs = WARM_TTL_MS) {
  if (typeof window === 'undefined' || !window.localStorage || !key) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      window.localStorage.removeItem(key);
      return null;
    }
    if (parsed.v != null && parsed.v < WARM_CACHE_SCHEMA_VERSION) {
      window.localStorage.removeItem(key);
      return null;
    }
    if (Date.now() - (parsed.ts || 0) > maxAgeMs) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed.data ?? null;
  } catch {
    try { window.localStorage.removeItem(key); } catch (error) { logIgnored('src/utils/localContentCache.js:365')(error); /* ignore */ }
    return null;
  }
}

function writeWarmJson(key, data) {
  if (typeof window === 'undefined' || !window.localStorage || !key) return;
  const serialized = JSON.stringify({ v: WARM_CACHE_SCHEMA_VERSION, ts: Date.now(), data });
  try {
    window.localStorage.setItem(key, serialized);
  } catch (err) {
    if (isQuotaError(err)) {
      try {
        sweepStaleWarmCaches({ aggressive: true });
        window.localStorage.setItem(key, serialized);
      } catch (error) { logIgnored('src/utils/localContentCache.js:380')(error); /* device-local cache is best-effort */ }
    }
  }
}

/**
 * Synchronous, uid-scoped warm profile cache (public + progression fields only,
 * zero private contact PII) so returning reloads authenticate immediately on frame 1
 * while Firestore attaches its live listener in the background.
 */
export function readWarmProfile(userId) {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_PROFILE_WARM_PREFIX}${userId}`, WARM_TTL_MS);
}

export function writeWarmProfile(userId, profile) {
  if (!userId || !profile || typeof profile !== 'object') return;
  const rawFollowers = profile.followerCount ?? profile.followersCount;
  const followerNum = rawFollowers != null && Number.isFinite(Number(rawFollowers)) ? Number(rawFollowers) : 0;
  const rawPosts = profile.postCount ?? profile.postsCount;
  const postNum = rawPosts != null && Number.isFinite(Number(rawPosts)) ? Number(rawPosts) : 0;
  const rawFriends = profile.friendCount ?? profile.friendsCount;
  const friendNum = rawFriends != null && Number.isFinite(Number(rawFriends)) ? Number(rawFriends) : null;
  const rawLikes = profile.likesReceived ?? profile.likesCount ?? profile.metrics?.likesCount ?? profile.metrics?.totalLikes ?? profile.postsLikesCount;
  const likesNum = rawLikes != null && Number.isFinite(Number(rawLikes)) ? Math.max(0, Number(rawLikes)) : null;
  const privacy = profile.privacy && typeof profile.privacy === 'object' ? profile.privacy : {};
  const scopeIsPublic = (section) => (
    (privacy[section] || DEFAULT_PROFILE_PRIVACY[section]) === VISIBILITY_SCOPES.EVERYONE
  );
  const identityPublic = scopeIsPublic('profileInfo');
  const linksPublic = scopeIsPublic('links');
  const creatorInfoPublic = scopeIsPublic('creatorInfo');
  const locationPublic = identityPublic && (profile.locationPrivacy || 'public') === 'public';

  // This is a device-local cache, not a second profile document. It must not
  // retain identity fields whose profile scope is narrower than EVERYONE, or
  // economic/progression values that are only meaningful after a fresh read.
  const compact = {
    uid: profile.uid || profile.id || userId,
    id: profile.id || profile.uid || userId,
    displayName: profile.displayName || null,
    username: profile.username || null,
    photoURL: profile.photoURL || null,
    coverPhoto: profile.coverPhoto || null,
    defaultTab: profile.defaultTab || 'posts',
    verified: Boolean(profile.verified || profile.isVerified),
    isVerified: Boolean(profile.isVerified || profile.verified),
    isProfileComplete: Boolean(profile.isProfileComplete || profile.profileCompletedAt),
    profileCompletedAt: profile.profileCompletedAt || null,
    accountStatus: profile.accountStatus || 'active',
    isDeleted: Boolean(profile.isDeleted),
    authProvider: profile.authProvider || null,
    followerCount: followerNum,
    followersCount: followerNum,
    followingCount: Number(profile.followingCount) || 0,
    postCount: postNum,
    postsCount: postNum,
    ...(friendNum !== null ? { friendCount: friendNum } : {}),
    ...(likesNum !== null ? { likesReceived: likesNum, postsLikesCount: likesNum } : {}),
    isCreator: Boolean(profile.isCreator),
    isRoyal: Boolean(profile.isRoyal),
    isPrivate: Boolean(profile.isPrivate),
    ...(identityPublic ? {
      firstName: profile.firstName || null,
      lastName: profile.lastName || null,
      bio: typeof profile.bio === 'string' ? profile.bio : '',
      tagline: typeof profile.tagline === 'string' ? profile.tagline : '',
      heraldicMotto: typeof profile.heraldicMotto === 'string' ? profile.heraldicMotto : '',
      ...(locationPublic ? { location: typeof profile.location === 'string' ? profile.location : '' } : {}),
      locationPrivacy: profile.locationPrivacy || 'public',
      website: typeof profile.website === 'string' ? profile.website : (typeof profile.websiteUrl === 'string' ? profile.websiteUrl : ''),
      pronouns: typeof profile.pronouns === 'string' ? profile.pronouns : '',
      profession: typeof profile.profession === 'string' ? profile.profession : '',
      education: typeof profile.education === 'string' ? profile.education : '',
      gender: typeof profile.gender === 'string' ? profile.gender : '',
    } : {}),
    ...(creatorInfoPublic && profile.creatorCategory ? { creatorCategory: profile.creatorCategory } : {}),
    ...(linksPublic && Array.isArray(profile.links) ? { links: profile.links } : {}),
  };
  writeWarmJson(`${LOCAL_PROFILE_WARM_PREFIX}${userId}`, compact);
}

const PUBLIC_PROFILE_WARM_TTL_MS = 5 * 60 * 1000;

/**
 * Viewer-scoped warm cache for projected public profiles (`viewerUid_targetKey`).
 * Stores only fields already projected for `viewerUid`, so visiting a citizen's
 * profile paints instantaneously while Firestore + capabilities revalidate cleanly.
 */
export function readWarmPublicProfile(viewerUid, targetKey) {
  if (!targetKey) return null;
  const vKey = viewerUid || 'anon';
  const tKey = String(targetKey).replace(/^@/, '').toLowerCase().trim();
  if (!tKey) return null;
  return readWarmJson(`${LOCAL_PUBLIC_PROFILE_WARM_PREFIX}${vKey}_${tKey}`, PUBLIC_PROFILE_WARM_TTL_MS);
}

export function writeWarmPublicProfile(viewerUid, targetKey, projected) {
  if (!targetKey || !projected || typeof projected !== 'object') return;
  const vKey = viewerUid || 'anon';
  const tKey = String(targetKey).replace(/^@/, '').toLowerCase().trim();
  if (!tKey) return;
  const safe = { ...projected };
  // Public warm entries are viewer-readable localStorage. Even though callers
  // pass an already-projected profile, strip every private/economy field here
  // so a future caller that forgets to project cannot persist a balance or PII.
  for (const field of [
    'email', 'phoneNumber', 'phone', 'emailVerified', 'phoneVerified',
    'coins', 'coinBalance', 'lockedCoins', 'balance', 'earnings',
    'totalEarned', 'lifetimeEarnings', 'withdrawableBalance',
    'stripeCustomerId', 'stripeAccountId', 'stripeSubscriptionId',
  ]) {
    delete safe[field];
  }
  writeWarmJson(`${LOCAL_PUBLIC_PROFILE_WARM_PREFIX}${vKey}_${tKey}`, safe);
  if (projected.uid && String(projected.uid).toLowerCase() !== tKey) {
    writeWarmJson(`${LOCAL_PUBLIC_PROFILE_WARM_PREFIX}${vKey}_${String(projected.uid).toLowerCase()}`, safe);
  }
}

export function invalidateWarmPublicProfilesForTarget(targetUid, viewerUid = null) {
  if (typeof window === 'undefined' || !window.localStorage || !targetUid) return;
  const storage = window.localStorage;
  const targetNorm = String(targetUid).replace(/^@/, '').toLowerCase().trim();
  const vPrefix = viewerUid ? `${LOCAL_PUBLIC_PROFILE_WARM_PREFIX}${viewerUid}_` : LOCAL_PUBLIC_PROFILE_WARM_PREFIX;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(vPrefix)) continue;
    if (key.endsWith(`_${targetNorm}`) || key.endsWith(`_${targetUid}`)) {
      storage.removeItem(key);
    }
  }
}

const PROFILE_POSTS_WARM_TTL_MS = 10 * 60 * 1000;

/**
 * Synchronous, viewer-scoped warm profile post grid cache (`viewerUid_targetUid`)
 * so both My Profile and Public Profiles paint posts on Frame 1 while Firestore
 * revalidates silently in the background.
 */
export function readWarmProfilePosts(viewerUid, targetUid) {
  if (!targetUid) return null;
  const vKey = viewerUid || 'anon';
  const tKey = String(targetUid).trim();
  if (!tKey) return null;
  return readWarmJson(`${LOCAL_PROFILE_POSTS_WARM_PREFIX}${vKey}_${tKey}`, PROFILE_POSTS_WARM_TTL_MS);
}

export function writeWarmProfilePosts(viewerUid, targetUid, data) {
  if (!targetUid || !data || typeof data !== 'object') return;
  const vKey = viewerUid || 'anon';
  const tKey = String(targetUid).trim();
  if (!tKey) return;
  const compactPosts = (Array.isArray(data.posts) ? data.posts : [])
    .filter((p) => p && p.id && !p.isDeleted && p.status !== 'deleted' && p.status !== 'scheduled')
    .slice(0, 12)
    .map(compactWarmFeedPost);
  writeWarmJson(`${LOCAL_PROFILE_POSTS_WARM_PREFIX}${vKey}_${tKey}`, {
    posts: compactPosts,
    postsCount: typeof data.postsCount === 'number' ? data.postsCount : null,
    postsLikesCount: typeof data.postsLikesCount === 'number' ? data.postsLikesCount : null,
    hasMore: Boolean(data.hasMore),
    nextCursor: data.nextCursor || null,
  });
}

const COMMENTS_WARM_TTL_MS = 15 * 60 * 1000;

/**
 * Synchronous warm comments cache keyed by `(postId, viewerUid)` so opening
 * CommentsDrawer renders cached comments immediately without a loading flash.
 */
export function readWarmComments(postId, viewerUid = null) {
  if (!postId) return null;
  const vKey = viewerUid || 'anon';
  return readWarmJson(`${LOCAL_COMMENTS_WARM_PREFIX}${postId}_${vKey}`, COMMENTS_WARM_TTL_MS);
}

export function writeWarmComments(postId, viewerUid = null, data) {
  if (!postId || !data || typeof data !== 'object') return;
  const vKey = viewerUid || 'anon';
  const compactComment = (c) => ({
    id: c.id,
    postId: c.postId || postId,
    userId: c.userId || c.authorId || null,
    userName: c.userName || c.authorName || null,
    userUsername: c.userUsername || c.authorUsername || '',
    userAvatar: c.userAvatar || c.authorPhoto || null,
    authorId: c.authorId || c.userId || null,
    authorName: c.authorName || c.userName || null,
    authorUsername: c.authorUsername || c.userUsername || null,
    authorPhoto: c.authorPhoto || c.userAvatar || null,
    authorVerified: Boolean(c.authorVerified ?? c.isVerified),
    authorCreator: Boolean(c.authorCreator ?? c.isCreator),
    content: typeof c.content === 'string' ? c.content.slice(0, 1500) : '',
    type: c.type || 'text',
    mediaUrl: c.mediaUrl || null,
    media: Array.isArray(c.media) ? c.media.slice(0, 2) : null,
    voiceNote: c.voiceNote || null,
    parentId: c.parentId || null,
    likes: Number(c.likes ?? c.likesCount) || 0,
    dislikes: Number(c.dislikes ?? c.dislikesCount) || 0,
    repliesCount: Number(c.repliesCount ?? c.replies?.length) || 0,
    likesBy: Array.isArray(c.likesBy) ? c.likesBy.slice(0, 50) : [],
    dislikesBy: Array.isArray(c.dislikesBy) ? c.dislikesBy.slice(0, 50) : [],
    reactionCounts: c.reactionCounts && typeof c.reactionCounts === 'object' ? { ...c.reactionCounts } : {},
    reactions: c.reactions || null,
    userLiked: c.userLiked !== undefined ? Boolean(c.userLiked) : undefined,
    userDisliked: c.userDisliked !== undefined ? Boolean(c.userDisliked) : undefined,
    isLiked: Boolean(c.isLiked ?? c.userLiked),
    isDisliked: Boolean(c.isDisliked ?? c.userDisliked),
    userReaction: c.userReaction || null,
    pinned: Boolean(c.pinned),
    isEdited: Boolean(c.isEdited),
    replies: Array.isArray(c.replies) ? c.replies.slice(0, 5).map(compactComment) : undefined,
    createdAt: c.createdAt instanceof Date ? c.createdAt.toISOString() : (c.createdAt || null),
    updatedAt: c.updatedAt instanceof Date ? c.updatedAt.toISOString() : (c.updatedAt || null),
  });
  const compactList = (Array.isArray(data.comments) ? data.comments : [])
    .filter((c) => c && c.id && !c.isDeleted && !c.isHidden)
    .slice(0, 30)
    .map(compactComment);
  writeWarmJson(`${LOCAL_COMMENTS_WARM_PREFIX}${postId}_${vKey}`, {
    comments: compactList,
    hasMore: Boolean(data.hasMore),
    pinnedId: data.pinnedId || null,
    ranking: data.ranking || 'best',
  });
}

function toWarmDateValue(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value?.toDate === 'function') {
    try { return value.toDate().toISOString(); } catch { return null; }
  }
  return value;
}

function compactWarmCommunity(community, viewerUid) {
  if (!community?.id) return null;
  const viewerMembership = community?.members?.[viewerUid] || community?.viewerMembership || null;
  // A secret community's document is members-only. Never persist one to a
  // viewer-scoped cache unless the viewer is (or was) a member, or a later
  // account on the device could read it from localStorage.
  if (community.privacy === 'secret' && !viewerMembership) return null;
  const stats = community.stats && typeof community.stats === 'object' ? community.stats : {};
  return {
    id: community.id,
    name: community.name || '',
    description: community.description || '',
    avatar: community.avatar || null,
    cover: community.cover || null,
    privacy: community.privacy || 'public',
    createdAt: toWarmDateValue(community.createdAt),
    settings: community.settings && typeof community.settings === 'object' ? community.settings : null,
    stats: {
      memberCount: stats.memberCount ?? community.memberCount ?? null,
      postCount: stats.postCount ?? community.postCount ?? null,
      eventCount: stats.eventCount ?? community.eventCount ?? null,
      activityScore: stats.activityScore ?? null,
    },
    viewerMembership: viewerMembership
      ? { role: viewerMembership.role || 'member', joinedAt: toWarmDateValue(viewerMembership.joinedAt) }
      : null,
    viewerIsMember: Boolean(viewerMembership),
    ...(Array.isArray(community.posts)
      ? {
          posts: community.posts
            .filter((p) => p && p.id && !p.isDeleted && p.status !== 'deleted')
            .slice(0, 12)
            .map(compactWarmFeedPost),
        }
      : {}),
  };
}

export function readWarmCommunity(viewerUid, communityId) {
  if (!communityId) return null;
  return readWarmJson(
    `${LOCAL_COMMUNITY_WARM_PREFIX}${viewerUid || 'anon'}_${communityId}`,
    COMMUNITY_WARM_TTL_MS
  );
}

export function writeWarmCommunity(viewerUid, communityId, community) {
  if (!communityId || !community) return;
  const compact = compactWarmCommunity(community, viewerUid);
  if (!compact) return;
  writeWarmJson(`${LOCAL_COMMUNITY_WARM_PREFIX}${viewerUid || 'anon'}_${communityId}`, compact);
}

export function removeWarmCommunity(viewerUid, communityId) {
  if (typeof window === 'undefined' || !window.localStorage || !communityId) return;
  try {
    window.localStorage.removeItem(`${LOCAL_COMMUNITY_WARM_PREFIX}${viewerUid || 'anon'}_${communityId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:679')(error); /* device-local cache is best-effort */ }
}

export function readWarmCommunities(viewerUid, scope = 'directory') {
  if (!viewerUid) return null;
  return readWarmJson(
    `${LOCAL_COMMUNITIES_WARM_PREFIX}${viewerUid}_${String(scope).slice(0, 120)}`,
    COMMUNITY_WARM_TTL_MS
  );
}

export function writeWarmCommunities(viewerUid, scope = 'directory', data) {
  if (!viewerUid || !data || !Array.isArray(data.communities)) return;
  writeWarmJson(`${LOCAL_COMMUNITIES_WARM_PREFIX}${viewerUid}_${String(scope).slice(0, 120)}`, {
    communities: data.communities
      .map((community) => compactWarmCommunity(community, viewerUid))
      .filter(Boolean)
      .slice(0, 20),
    hasMore: Boolean(data.hasMore),
    nextCursor: data.nextCursor || null,
  });
}

export function removeWarmCommunities(viewerUid) {
  if (typeof window === 'undefined' || !window.localStorage || !viewerUid) return;
  const storage = window.localStorage;
  const prefix = `${LOCAL_COMMUNITIES_WARM_PREFIX}${viewerUid}_`;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const key = storage.key(i);
    if (key && key.startsWith(prefix)) storage.removeItem(key);
  }
}

function compactWarmEvent(event, viewerUid) {
  if (!event?.id) return null;
  const viewerRsvp = event?.attendees?.[viewerUid] || event?.viewerRsvp || null;
  const stats = event.stats && typeof event.stats === 'object' ? event.stats : {};
  return {
    id: event.id,
    title: event.title || '',
    description: typeof event.description === 'string' ? event.description.slice(0, 2000) : '',
    coverImage: event.coverImage || event.image || null,
    startDate: toWarmDateValue(event.startDate),
    endDate: toWarmDateValue(event.endDate),
    timezone: event.timezone || null,
    location: event.location || null,
    type: event.type || 'physical',
    status: event.status || 'published',
    organizerId: event.organizerId || null,
    organizerName: event.organizerName || null,
    organizerPhoto: event.organizerPhoto || null,
    communityId: event.communityId || null,
    capacity: event.capacity ?? null,
    tickets: event.tickets && typeof event.tickets === 'object' ? event.tickets : null,
    stats: {
      attendeeCount: stats.attendeeCount ?? event.attendeeCount ?? null,
      waitlistCount: stats.waitlistCount ?? event.waitlistCount ?? null,
    },
    viewerRsvp: viewerRsvp
      ? {
          status: viewerRsvp.status || null,
          ticketId: viewerRsvp.ticketId || null,
          paymentStatus: viewerRsvp.paymentStatus || null,
        }
      : null,
    updatedAt: toWarmDateValue(event.updatedAt),
  };
}

export function readWarmEvent(viewerUid, eventId) {
  if (!eventId) return null;
  return readWarmJson(
    `${LOCAL_EVENT_WARM_PREFIX}${viewerUid || 'anon'}_${eventId}`,
    EVENT_WARM_TTL_MS
  );
}

export function writeWarmEvent(viewerUid, eventId, event) {
  if (!eventId || !event) return;
  const compact = compactWarmEvent(event, viewerUid);
  if (!compact) return;
  writeWarmJson(`${LOCAL_EVENT_WARM_PREFIX}${viewerUid || 'anon'}_${eventId}`, compact);
}

export function removeWarmEvent(viewerUid, eventId) {
  if (typeof window === 'undefined' || !window.localStorage || !eventId) return;
  try {
    window.localStorage.removeItem(`${LOCAL_EVENT_WARM_PREFIX}${viewerUid || 'anon'}_${eventId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:767')(error); /* device-local cache is best-effort */ }
}

export function readWarmEvents(viewerUid, scope = 'discovery') {
  if (!viewerUid) return null;
  return readWarmJson(
    `${LOCAL_EVENTS_WARM_PREFIX}${viewerUid}_${String(scope).slice(0, 120)}`,
    EVENT_WARM_TTL_MS
  );
}

export function writeWarmEvents(viewerUid, scope = 'discovery', data) {
  if (!viewerUid || !data || !Array.isArray(data.events)) return;
  writeWarmJson(`${LOCAL_EVENTS_WARM_PREFIX}${viewerUid}_${String(scope).slice(0, 120)}`, {
    events: data.events
      .map((event) => compactWarmEvent(event, viewerUid))
      .filter(Boolean)
      .slice(0, 20),
    hasMore: Boolean(data.hasMore),
    nextCursor: data.nextCursor || null,
  });
}

export function removeWarmEvents(viewerUid) {
  if (typeof window === 'undefined' || !window.localStorage || !viewerUid) return;
  const storage = window.localStorage;
  const prefix = `${LOCAL_EVENTS_WARM_PREFIX}${viewerUid}_`;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const key = storage.key(i);
    if (key && key.startsWith(prefix)) storage.removeItem(key);
  }
}

export function readWarmRelationship(viewerUid, targetUid) {
  if (!viewerUid || !targetUid) return null;
  return readWarmJson(
    `${LOCAL_RELATIONSHIP_WARM_PREFIX}${viewerUid}_${targetUid}`,
    RELATIONSHIP_WARM_TTL_MS
  );
}

export function writeWarmRelationship(viewerUid, targetUid, edge) {
  if (!viewerUid || !targetUid || !edge || typeof edge !== 'object') return;
  writeWarmJson(`${LOCAL_RELATIONSHIP_WARM_PREFIX}${viewerUid}_${targetUid}`, {
    uid: targetUid,
    isOwner: Boolean(edge.isOwner),
    isFollowing: Boolean(edge.isFollowing),
    isFollower: Boolean(edge.isFollower),
    isMutualFriend: Boolean(edge.isMutualFriend),
    isBlocking: Boolean(edge.isBlocking),
    isBlockedBy: Boolean(edge.isBlockedBy),
    isBlocked: Boolean(edge.isBlocked),
    isMuted: Boolean(edge.isMuted),
    isRestricted: Boolean(edge.isRestricted),
    requestStatus: edge.requestStatus || null,
    canMessage: edge.canMessage !== false,
    canViewPrivate: Boolean(edge.canViewPrivate),
  });
}

export function invalidateWarmRelationship(viewerUid, targetUid) {
  if (typeof window === 'undefined' || !window.localStorage || !viewerUid || !targetUid) return;
  try {
    window.localStorage.removeItem(`${LOCAL_RELATIONSHIP_WARM_PREFIX}${viewerUid}_${targetUid}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:831')(error); /* device-local cache is best-effort */ }
}

export function invalidateWarmRelationshipsForTarget(targetUid) {
  if (typeof window === 'undefined' || !window.localStorage || !targetUid) return;
  const storage = window.localStorage;
  const suffix = `_${targetUid}`;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const key = storage.key(i);
    if (key && key.startsWith(LOCAL_RELATIONSHIP_WARM_PREFIX) && key.endsWith(suffix)) {
      storage.removeItem(key);
    }
  }
}

export function invalidateWarmRelationshipsForUser(uid) {
  if (typeof window === 'undefined' || !window.localStorage || !uid) return;
  const storage = window.localStorage;
  const prefix = `${LOCAL_RELATIONSHIP_WARM_PREFIX}${uid}_`;
  const suffix = `_${uid}`;
  for (let i = storage.length - 1; i >= 0; i -= 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(LOCAL_RELATIONSHIP_WARM_PREFIX)) continue;
    if (key.startsWith(prefix) || key.endsWith(suffix)) storage.removeItem(key);
  }
}

export function readWarmEconomy(uid, scope = 'wallet') {
  if (!uid) return null;
  return readWarmJson(
    `${LOCAL_ECONOMY_WARM_PREFIX}${uid}_${String(scope).slice(0, 80)}`,
    ECONOMY_WARM_TTL_MS
  );
}

export function writeWarmEconomy(uid, scope = 'wallet', data) {
  if (!uid || !data || typeof data !== 'object') return;
  writeWarmJson(`${LOCAL_ECONOMY_WARM_PREFIX}${uid}_${String(scope).slice(0, 80)}`, data);
}

export function readWarmSearch(uid, scope = 'trending') {
  if (!uid) return null;
  return readWarmJson(
    `${LOCAL_SEARCH_WARM_PREFIX}${uid}_${String(scope).slice(0, 120)}`,
    SEARCH_WARM_TTL_MS
  );
}

export function writeWarmSearch(uid, scope = 'trending', data) {
  if (!uid || data == null) return;
  writeWarmJson(`${LOCAL_SEARCH_WARM_PREFIX}${uid}_${String(scope).slice(0, 120)}`, data);
}

export function removeWarmSearch(uid) {
  if (typeof window === 'undefined' || !window.localStorage || !uid) return;
  try {
    const storage = window.localStorage;
    const prefix = `${LOCAL_SEARCH_WARM_PREFIX}${uid}_`;
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) {
        storage.removeItem(key);
      }
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:895')(error); /* device-local cache is best-effort */ }
}

function compactWarmSavedItem(item) {
  if (!item || !item.id) return null;
  return {
    id: String(item.id),
    source: item.source === 'video' ? 'video' : 'post',
    title: String(item.title || '').slice(0, 200),
    type: item.type || 'text',
    thumbnail: item.thumbnail || null,
    savedAt: item.savedAt || null,
    videoId: item.videoId || null,
    canonicalPostId: item.canonicalPostId || null,
    author: {
      name: String(item.author?.name || '').slice(0, 120),
      username: String(item.author?.username || '').slice(0, 80),
      avatar: item.author?.avatar || null,
    },
    tags: Array.isArray(item.tags) ? item.tags.slice(0, 5).map((tag) => String(tag).slice(0, 60)) : [],
  };
}

export function readWarmSaved(userId) {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_SAVED_WARM_PREFIX}${userId}`, SAVED_WARM_TTL_MS);
}

export function writeWarmSaved(userId, data) {
  if (!userId || !data || typeof data !== 'object') return;
  const items = Array.isArray(data.items)
    ? data.items.map(compactWarmSavedItem).filter(Boolean).slice(0, 60)
    : [];
  if (items.length === 0) {
    removeWarmSaved(userId);
    return;
  }
  writeWarmJson(`${LOCAL_SAVED_WARM_PREFIX}${userId}`, {
    items,
    hasMore: Boolean(data.hasMore),
  });
}

export function patchWarmSaved(userId, removeIds = []) {
  if (!userId) return;
  const key = `${LOCAL_SAVED_WARM_PREFIX}${userId}`;
  const current = readWarmJson(key, SAVED_WARM_TTL_MS);
  if (!current || !Array.isArray(current.items)) return;
  const removed = new Set((Array.isArray(removeIds) ? removeIds : [removeIds]).filter(Boolean).map(String));
  const items = current.items.filter((item) => !removed.has(String(item?.id)));
  if (items.length === 0) {
    removeWarmSaved(userId);
    return;
  }
  writeWarmJson(key, { items, hasMore: Boolean(current.hasMore) });
}

export function removeWarmSaved(userId) {
  if (!userId || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(`${LOCAL_SAVED_WARM_PREFIX}${userId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:956')(error); /* device-local cache is best-effort */ }
}

function compactWarmMarketplaceItem(item) {
  if (!item || !item.id) return null;
  return {
    id: String(item.id),
    title: String(item.title || '').slice(0, 200),
    category: item.category || 'Digital Assets',
    priceCoins: Number(item.priceCoins) || 0,
    priceUsd: item.priceUsd != null ? Number(item.priceUsd) : null,
    image: item.image || null,
    description: String(item.description || '').slice(0, 400),
    includes: Array.isArray(item.includes) ? item.includes.slice(0, 10).map((value) => String(value).slice(0, 120)) : undefined,
    stock: item.stock != null ? Number(item.stock) : undefined,
    creatorId: item.creatorId || null,
    creator: {
      id: item.creator?.id || item.creatorId || null,
      name: String(item.creator?.name || '').slice(0, 120),
      username: item.creator?.username || null,
      avatar: item.creator?.avatar || null,
    },
  };
}

export function readWarmMarketplace(uid, category = 'All') {
  if (!uid) return null;
  return readWarmJson(
    `${LOCAL_MARKETPLACE_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`,
    MARKETPLACE_WARM_TTL_MS
  );
}

export function writeWarmMarketplace(uid, category = 'All', items) {
  if (!uid || !Array.isArray(items)) return;
  if (items.length === 0) {
    removeWarmMarketplace(uid, category);
    return;
  }
  writeWarmJson(
    `${LOCAL_MARKETPLACE_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`,
    items.map(compactWarmMarketplaceItem).filter(Boolean).slice(0, 60)
  );
}

export function removeWarmMarketplace(uid, category = null) {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return;
  const storage = window.localStorage;
  if (category != null) {
    try {
      storage.removeItem(`${LOCAL_MARKETPLACE_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`);
    } catch (error) { logIgnored('src/utils/localContentCache.js:1007')(error); /* device-local cache is best-effort */ }
    return;
  }
  const prefix = `${LOCAL_MARKETPLACE_WARM_PREFIX}${uid}_`;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:1016')(error); /* device-local cache is best-effort */ }
}

function compactWarmSpace(space) {
  if (!space || !space.id) return null;
  const compactPeople = (list, max) => (Array.isArray(list)
    ? list.slice(0, max).map((person) => ({
        id: person?.id || null,
        name: String(person?.name || '').slice(0, 120),
        avatar: person?.avatar || null,
      }))
    : []);
  return {
    id: String(space.id),
    title: String(space.title || '').slice(0, 200),
    category: space.category || 'General',
    isLive: space.isLive !== false,
    isRecording: Boolean(space.isRecording),
    startedAt: space.startedAt || null,
    tipsTotalCoins: Number(space.tipsTotalCoins) || 0,
    audienceCount: Number(space.audienceCount) || 0,
    hostId: space.hostId || null,
    host: {
      id: space.host?.id || space.hostId || null,
      name: String(space.host?.name || '').slice(0, 120),
      username: space.host?.username || null,
      avatar: space.host?.avatar || null,
    },
    speakers: compactPeople(space.speakers, 20),
    listeners: compactPeople(space.listeners, 30),
  };
}

export function readWarmSpaces(uid, category = 'All') {
  if (!uid) return null;
  return readWarmJson(
    `${LOCAL_SPACES_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`,
    SPACES_WARM_TTL_MS
  );
}

export function writeWarmSpaces(uid, category = 'All', items) {
  if (!uid || !Array.isArray(items)) return;
  if (items.length === 0) {
    removeWarmSpaces(uid, category);
    return;
  }
  writeWarmJson(
    `${LOCAL_SPACES_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`,
    items.map(compactWarmSpace).filter(Boolean).slice(0, 40)
  );
}

export function removeWarmSpaces(uid, category = null) {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return;
  const storage = window.localStorage;
  if (category != null) {
    try {
      storage.removeItem(`${LOCAL_SPACES_WARM_PREFIX}${uid}_${String(category || 'All').slice(0, 80)}`);
    } catch (error) { logIgnored('src/utils/localContentCache.js:1075')(error); /* device-local cache is best-effort */ }
    return;
  }
  const prefix = `${LOCAL_SPACES_WARM_PREFIX}${uid}_`;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:1084')(error); /* device-local cache is best-effort */ }
}

function compactWarmFeedPost(p) {
  return {
    id: p.id,
    type: p.type,
    content: p.content,
    title: p.title || null,
    description: p.description || null,
    thumbnailUrl: p.thumbnailUrl || null,
    videoUrl: p.videoUrl || null,
    muxPlaybackId: p.muxPlaybackId || null,
    playbackPolicy: p.playbackPolicy || null,
    canonicalPostId: p.canonicalPostId || null,
    media: Array.isArray(p.media)
      ? p.media.slice(0, 4).map((m) => ({
          type: m.type,
          url: m.url,
          thumbnail: m.thumbnail,
          aspectRatio: m.aspectRatio,
          width: m.width,
          height: m.height,
          duration: m.duration,
        }))
      : [],
    authorId: p.authorId,
    authorName: p.authorName,
    authorUsername: p.authorUsername,
    authorPhoto: p.authorPhoto,
    authorIsPrivate: Boolean(p.authorIsPrivate),
    visibility: p.visibility || 'public',
    isVerified: Boolean(p.isVerified),
    isCreator: Boolean(p.isCreator),
    stats: p.stats
      ? {
          likes: p.stats.likes,
          comments: p.stats.comments,
          shares: p.stats.shares,
          saves: p.stats.saves,
          gifts: p.stats.gifts,
          giftValue: p.stats.giftValue,
          views: p.stats.views,
          pollVotes: p.stats.pollVotes,
        }
      : {},
    poll: p.poll || null,
    question: p.question || null,
    link: p.link || null,
    event: p.event || null,
    audio: p.audio || null,
    hashtags: Array.isArray(p.hashtags) ? p.hashtags.slice(0, 12) : undefined,
    location: p.location || null,
    repostData: p.repostData || null,
    quotedPost: p.quotedPost || null,
    originalPostId: p.originalPostId || null,
    originalAuthorId: p.originalAuthorId || null,
    originalAuthorName: p.originalAuthorName || null,
    originalContent: p.originalContent || null,
    originalMedia: p.originalMedia || null,
    commercialDisclosure: p.commercialDisclosure || null,
    partnership: p.partnership || null,
    safetyAccessibility: p.safetyAccessibility || null,
    isSponsored: Boolean(p.isSponsored),
    isAd: Boolean(p.isAd),
    campaignId: p.campaignId || null,
    adCampaignId: p.adCampaignId || null,
    cta: p.cta || null,
    ctaText: p.ctaText || null,
    ctaLink: p.ctaLink || null,
    pinned: Boolean(p.pinned),
    pinnedCommentId: p.pinnedCommentId || null,
    engagementControls: p.engagementControls || null,
    isBoosted: Boolean(p.isBoosted || p.boostData),
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
    rankingMetadata: p.rankingMetadata ?? null,
  };
}

/**
 * Synchronous, uid-scoped & tab-scoped warm feed snapshot (up to 12 lightweight posts)
 * so HomeScreen renders cached content on frame 1 while IDB & Firestore
 * revalidate in the background. Purged by `purgeDeviceLocalContent` on sign-out.
 */
export function readWarmFeed(userId, tab = 'foryou') {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return null;
  const safeTab = String(tab || 'foryou').toLowerCase();
  const tryKey = (key) => {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.posts) || (parsed.v != null && parsed.v < WARM_CACHE_SCHEMA_VERSION)) {
        window.localStorage.removeItem(key);
        return null;
      }
      if (Date.now() - (parsed.ts || 0) > WARM_TTL_MS) {
        window.localStorage.removeItem(key);
        return null;
      }
      return parsed.posts;
    } catch {
      try { window.localStorage.removeItem(key); } catch (error) { logIgnored('src/utils/localContentCache.js:1186')(error); /* ignore */ }
      return null;
    }
  };
  const tabbed = tryKey(`${LOCAL_FEED_WARM_PREFIX}${userId}_${safeTab}`);
  if (tabbed) return tabbed;
  return safeTab === 'foryou' ? tryKey(`${LOCAL_FEED_WARM_PREFIX}${userId}`) : null;
}

export function writeWarmFeed(userId, posts, tab = 'foryou') {
  if (typeof window === 'undefined' || !window.localStorage || !userId || !Array.isArray(posts)) return;
  const safeTab = String(tab || 'foryou').toLowerCase();
  const compact = posts.slice(0, 12).filter((p) => p && p.id && !p.isDeleted).map(compactWarmFeedPost);
  const payload = JSON.stringify({ v: WARM_CACHE_SCHEMA_VERSION, ts: Date.now(), posts: compact });
  const writeKeys = () => {
    window.localStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}${userId}_${safeTab}`, payload);
    if (safeTab === 'foryou') {
      window.localStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}${userId}`, payload);
    }
  };
  try {
    writeKeys();
  } catch (err) {
    if (isQuotaError(err)) {
      try {
        sweepStaleWarmCaches({ aggressive: true });
        writeKeys();
      } catch (error) { logIgnored('src/utils/localContentCache.js:1213')(error); /* device-local cache is best-effort */ }
    }
  }
}

/** Updates one post in place across warm feed and warm profile-post caches. */
export function patchWarmFeedPost(userId, postId, patchOrUpdater) {
  if (typeof window === 'undefined' || !window.localStorage || !postId) return;
  const storage = window.localStorage;
  const feedPrefix = userId ? `${LOCAL_FEED_WARM_PREFIX}${userId}` : null;
  const writePatched = (key, payload) => {
    try {
      storage.setItem(key, JSON.stringify(payload));
    } catch (err) {
      if (isQuotaError(err)) {
        try {
          sweepStaleWarmCaches({ aggressive: true });
          storage.setItem(key, JSON.stringify(payload));
        } catch (error) { logIgnored('src/utils/localContentCache.js:1231')(error); /* device-local cache is best-effort */ }
      }
    }
  };

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    const isFeedKey = Boolean(feedPrefix && key.startsWith(feedPrefix));
    const isProfilePostsKey = key.startsWith(LOCAL_PROFILE_POSTS_WARM_PREFIX);
    if (!isFeedKey && !isProfilePostsKey) continue;
    try {
      const parsed = JSON.parse(storage.getItem(key) || 'null');
      const container = isProfilePostsKey ? parsed?.data : parsed;
      if (!container || !Array.isArray(container.posts)) continue;
      let changed = false;
      const nextPosts = container.posts.map((p) => {
        if (!p || p.id !== postId) return p;
        changed = true;
        const next = typeof patchOrUpdater === 'function' ? patchOrUpdater(p) : { ...p, ...patchOrUpdater };
        return compactWarmFeedPost(next);
      });
      if (changed) {
        if (isProfilePostsKey) {
          writePatched(key, { ...parsed, ts: Date.now(), data: { ...container, posts: nextPosts } });
        } else {
          writePatched(key, { ...parsed, posts: nextPosts });
        }
      }
    } catch (error) { logIgnored('src/utils/localContentCache.js:1260')(error); /* ignore */ }
  }
}

/** Removes a deleted/hidden post from warm feed, profile-post, saved, and optimistic local caches. */
export function removeWarmFeedPost(userId, postId) {
  if (typeof window === 'undefined' || !window.localStorage || !postId) return;
  const storage = window.localStorage;
  const feedPrefix = userId ? `${LOCAL_FEED_WARM_PREFIX}${userId}` : null;
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key) continue;
    if (feedPrefix && key.startsWith(feedPrefix)) {
      try {
        const parsed = JSON.parse(storage.getItem(key) || 'null');
        if (!parsed || !Array.isArray(parsed.posts)) continue;
        const filtered = parsed.posts.filter((p) => p && p.id !== postId);
        if (filtered.length !== parsed.posts.length) {
          storage.setItem(key, JSON.stringify({ ...parsed, posts: filtered }));
        }
      } catch (error) { logIgnored('src/utils/localContentCache.js:1280')(error); /* ignore */ }
    } else if (key.startsWith(LOCAL_PROFILE_POSTS_WARM_PREFIX)) {
      try {
        const parsed = JSON.parse(storage.getItem(key) || 'null');
        const container = parsed?.data;
        if (!container || !Array.isArray(container.posts)) continue;
        const filtered = container.posts.filter((p) => p && p.id !== postId);
        if (filtered.length !== container.posts.length) {
          storage.setItem(key, JSON.stringify({ ...parsed, data: { ...container, posts: filtered } }));
        }
      } catch (error) { logIgnored('src/utils/localContentCache.js:1290')(error); /* ignore */ }
    }
  }
  if (userId) {
    patchWarmSaved(userId, [postId]);
  }
  try {
    const rawLocal = storage.getItem(LOCAL_POSTS_KEY);
    if (rawLocal) {
      const localList = JSON.parse(rawLocal);
      if (Array.isArray(localList)) {
        const nextLocal = localList.filter((p) => p && p.id !== postId);
        if (nextLocal.length !== localList.length) {
          storage.setItem(LOCAL_POSTS_KEY, JSON.stringify(nextLocal));
        }
      }
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:1307')(error); /* ignore */ }
}

/** Removes all warm feed/sparks/stories entries from a blocked/muted author for `userId`. */
export function invalidateWarmFeedsForAuthor(userId, authorId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId || !authorId) return;
  const storage = window.localStorage;
  const feedPrefix = `${LOCAL_FEED_WARM_PREFIX}${userId}`;
  const sparksPrefix = `${LOCAL_SPARKS_WARM_PREFIX}${userId}`;
  const storiesPrefix = `${LOCAL_STORIES_WARM_PREFIX}${userId}`;

  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (k) keys.push(k);
  }

  for (const key of keys) {
    if (key.startsWith(feedPrefix)) {
      try {
        const parsed = JSON.parse(storage.getItem(key) || 'null');
        if (parsed && Array.isArray(parsed.posts)) {
          const filtered = parsed.posts.filter((p) => p && p.authorId !== authorId && p.userId !== authorId);
          if (filtered.length !== parsed.posts.length) {
            storage.setItem(key, JSON.stringify({ ...parsed, posts: filtered }));
          }
        }
      } catch (error) { logIgnored('src/utils/localContentCache.js:1334')(error); /* ignore */ }
    } else if (key.startsWith(sparksPrefix)) {
      try {
        const parsed = JSON.parse(storage.getItem(key) || 'null');
        if (parsed && Array.isArray(parsed.data)) {
          const filtered = parsed.data.filter((v) => v && v.authorId !== authorId && v.userId !== authorId);
          if (filtered.length !== parsed.data.length) {
            storage.setItem(key, JSON.stringify({ ...parsed, data: filtered }));
          }
        }
      } catch (error) { logIgnored('src/utils/localContentCache.js:1344')(error); /* ignore */ }
    } else if (key.startsWith(storiesPrefix)) {
      storage.removeItem(key);
    }
  }
}

/** Drops any warm connections snapshot belonging to or targeting `uid`. */
export function invalidateWarmConnections(uid, { preserveSafety = false } = {}) {
  if (typeof window === 'undefined' || !window.localStorage || !uid) return;
  const storage = window.localStorage;
  const keys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (
      key &&
      key.startsWith(LOCAL_CONNECTIONS_WARM_PREFIX) &&
      (key.startsWith(`${LOCAL_CONNECTIONS_WARM_PREFIX}${uid}_`) || key.endsWith(`_${uid}`))
    ) {
      keys.push(key);
    }
  }
  for (const k of keys) storage.removeItem(k);
  if (!preserveSafety) {
    invalidateWarmSafetyGraph(uid);
  }
}

/** Atomically patches an existing warm profile snapshot without discarding unrelated fields. */
export function patchWarmProfile(userId, patchOrUpdater) {
  if (!userId || !patchOrUpdater) return;
  const existing = readWarmProfile(userId);
  if (!existing || typeof existing !== 'object') return;
  const next = typeof patchOrUpdater === 'function'
    ? patchOrUpdater(existing)
    : { ...existing, ...patchOrUpdater };
  if (next && typeof next === 'object') {
    writeWarmProfile(userId, { ...next, uid: userId, id: userId });
  }
}

/** Atomically patches cached warm connections across viewer-scoped keys after a follow/request toggle. */
export function patchWarmConnectionsFollow(
  viewerUid,
  targetUid,
  { isFollowing = false, requestStatus = null, isMutualFriend = null, targetProfile = null } = {}
) {
  if (typeof window === 'undefined' || !window.localStorage || !viewerUid || !targetUid) return;
  const storage = window.localStorage;
  const prefix = `${LOCAL_CONNECTIONS_WARM_PREFIX}${viewerUid}_`;
  const patchRow = (row) => {
    if (!row || (row.id !== targetUid && row.uid !== targetUid)) return row;
    const nextMutual = typeof isMutualFriend === 'boolean'
      ? isMutualFriend
      : Boolean(isFollowing && row.isFollower);
    return {
      ...row,
      isFollowing: Boolean(isFollowing),
      isMutualFriend: nextMutual,
      requestStatus: isFollowing ? null : (requestStatus ?? null),
    };
  };

  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const targetOwnerId = key.slice(prefix.length);
    const warm = readWarmConnections(viewerUid, targetOwnerId);
    if (!warm || typeof warm !== 'object') continue;

    const followers = Array.isArray(warm.followers) ? warm.followers.map(patchRow) : warm.followers;
    const suggestions = Array.isArray(warm.suggestions) ? warm.suggestions.map(patchRow) : warm.suggestions;
    let following = Array.isArray(warm.following) ? warm.following.map(patchRow) : warm.following;
    let friends = Array.isArray(warm.friends) ? warm.friends.map(patchRow) : warm.friends;

    if (targetOwnerId === viewerUid) {
      const candidate = targetProfile ||
        (Array.isArray(followers) && followers.find((r) => (r?.id || r?.uid) === targetUid)) ||
        (Array.isArray(following) && following.find((r) => (r?.id || r?.uid) === targetUid)) ||
        (Array.isArray(friends) && friends.find((r) => (r?.id || r?.uid) === targetUid)) ||
        (Array.isArray(suggestions) && suggestions.find((r) => (r?.id || r?.uid) === targetUid)) ||
        null;
      const computedMutual = typeof isMutualFriend === 'boolean'
        ? isMutualFriend
        : Boolean(isFollowing && candidate?.isFollower);

      if (Array.isArray(following)) {
        if (isFollowing) {
          const exists = following.some((r) => (r?.id || r?.uid) === targetUid);
          if (!exists && candidate) {
            following = [{ ...candidate, isFollowing: true, isMutualFriend: computedMutual, requestStatus: null }, ...following];
          }
        } else {
          following = following.filter((r) => (r?.id || r?.uid) !== targetUid);
        }
      }
      if (Array.isArray(friends)) {
        if (isFollowing && computedMutual) {
          const exists = friends.some((r) => (r?.id || r?.uid) === targetUid);
          if (!exists && candidate) {
            friends = [{ ...candidate, isFollowing: true, isMutualFriend: true, requestStatus: null }, ...friends];
          }
        } else if (!isFollowing || isMutualFriend === false) {
          friends = friends.filter((r) => (r?.id || r?.uid) !== targetUid);
        }
      }
    }

    writeWarmConnections(viewerUid, targetOwnerId, {
      ...warm,
      ...(Array.isArray(followers) ? { followers } : {}),
      ...(Array.isArray(following) ? { following } : {}),
      ...(Array.isArray(friends) ? { friends } : {}),
      ...(Array.isArray(suggestions) ? { suggestions } : {}),
    });
  }
}

/** Unified local comment cache helpers shared across commentService & CommentsDrawer. */
export function getLocalComments(postId, viewerUid = null) {
  if (typeof window === 'undefined' || !window.localStorage || !postId) return [];
  const merged = [];
  const seen = new Set();
  const keys = [`${LOCAL_COMMENTS_PREFIX}${postId}`];
  if (viewerUid) keys.unshift(`${LOCAL_COMMENTS_PREFIX}${viewerUid}_${postId}`);
  for (const key of keys) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item && item.id && !seen.has(item.id) && !item.isDeleted && !item.isHidden) {
          seen.add(item.id);
          merged.push(item);
        }
      }
    } catch (error) { logIgnored('src/utils/localContentCache.js:1481')(error); /* ignore */ }
  }
  return merged;
}

export function saveLocalComment(postId, comment, viewerUid = null) {
  if (typeof window === 'undefined' || !window.localStorage || !postId || !comment?.id) return;
  const keys = [`${LOCAL_COMMENTS_PREFIX}${postId}`];
  if (viewerUid) keys.push(`${LOCAL_COMMENTS_PREFIX}${viewerUid}_${postId}`);
  for (const key of keys) {
    try {
      const current = JSON.parse(window.localStorage.getItem(key) || '[]');
      const list = Array.isArray(current) ? current.filter((c) => c && c.id !== comment.id) : [];
      list.unshift({
        ...comment,
        createdAt: comment.createdAt instanceof Date ? comment.createdAt.toISOString() : (comment.createdAt || new Date().toISOString()),
      });
      window.localStorage.setItem(key, JSON.stringify(list.slice(0, 50)));
    } catch (error) { logIgnored('src/utils/localContentCache.js:1499')(error); /* ignore */ }
  }
}

export function removeLocalComment(postId, commentId, viewerUid = null) {
  if (typeof window === 'undefined' || !window.localStorage || !postId || !commentId) return;
  const storage = window.localStorage;
  const suffix = `_${postId}`;
  const exact = `${LOCAL_COMMENTS_PREFIX}${postId}`;
  const scoped = viewerUid ? `${LOCAL_COMMENTS_PREFIX}${viewerUid}_${postId}` : null;
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(LOCAL_COMMENTS_PREFIX)) continue;
    if (key !== exact && key !== scoped && !key.endsWith(suffix)) continue;
    try {
      const list = JSON.parse(storage.getItem(key) || '[]');
      if (Array.isArray(list)) {
        const next = list.filter((c) => c && c.id !== commentId);
        if (next.length === 0) storage.removeItem(key);
        else storage.setItem(key, JSON.stringify(next));
      }
    } catch (error) { logIgnored('src/utils/localContentCache.js:1520')(error); /* ignore */ }
  }
}

/** Synchronous, uid-scoped warm Sparks/Reels cache */
export function readWarmSparks(userId, tab = 'sparks') {
  const uidKey = userId || 'anon';
  return readWarmJson(`${LOCAL_SPARKS_WARM_PREFIX}${uidKey}_${String(tab || 'sparks').toLowerCase()}`, SHORT_WARM_TTL_MS);
}

export function writeWarmSparks(userId, items, tab = 'sparks') {
  if (!Array.isArray(items)) return;
  const uidKey = userId || 'anon';
  const compact = items.slice(0, 10).map((v) => ({
    id: v.id,
    title: v.title || '',
    description: v.description || '',
    caption: v.caption || '',
    videoUrl: v.videoUrl || v.videoURL || v.mediaURL || null,
    playbackUrl: v.playbackUrl || v.hlsUrl || null,
    thumbnailUrl: v.thumbnailUrl || v.posterUrl || null,
    duration: Number(v.duration) || 0,
    aspectRatio: v.aspectRatio || '9:16',
    authorId: v.authorId || v.userId || null,
    authorName: v.authorName || null,
    authorUsername: v.authorUsername || null,
    authorPhoto: v.authorPhoto || null,
    isSpark: v.isSpark !== false,
    isReel: Boolean(v.isReel),
    likesCount: Number(v.likesCount ?? v.stats?.likes) || 0,
    commentsCount: Number(v.commentsCount ?? v.stats?.comments) || 0,
    sharesCount: Number(v.sharesCount ?? v.stats?.shares) || 0,
    viewsCount: Number(v.viewsCount ?? v.stats?.views) || 0,
    createdAt: v.createdAt instanceof Date ? v.createdAt.toISOString() : v.createdAt || null,
  }));
  writeWarmJson(`${LOCAL_SPARKS_WARM_PREFIX}${uidKey}_${String(tab || 'sparks').toLowerCase()}`, compact);
}

/** Synchronous, uid-scoped warm Stories/Vibes cache */
export function readWarmStories(userId, scope = 'feed') {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_STORIES_WARM_PREFIX}${userId}_${scope}`, SHORT_WARM_TTL_MS);
}

export function writeWarmStories(userId, data, scope = 'feed') {
  if (!userId || !data) return;
  writeWarmJson(`${LOCAL_STORIES_WARM_PREFIX}${userId}_${scope}`, data);
}

export function removeWarmStories(userId, scope = null) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return;
  const storage = window.localStorage;
  if (scope != null) {
    try {
      storage.removeItem(`${LOCAL_STORIES_WARM_PREFIX}${userId}_${scope}`);
    } catch (error) { logIgnored('src/utils/localContentCache.js:1575')(error); /* device-local cache is best-effort */ }
    return;
  }
  const prefix = `${LOCAL_STORIES_WARM_PREFIX}${userId}_`;
  try {
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:1584')(error); /* device-local cache is best-effort */ }
}

/** Synchronous, uid-scoped warm Messaging inbox cache */
function serializeTimestampMap(map) {
  if (!map || typeof map !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (!v) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v?.toMillis === 'function') out[k] = v.toMillis();
    else if (typeof v?.toDate === 'function') out[k] = v.toDate().getTime();
    else if (v instanceof Date) out[k] = v.getTime();
    else if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function readWarmConversations(userId) {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_CONVS_WARM_PREFIX}${userId}`, SHORT_WARM_TTL_MS);
}

export function writeWarmConversations(userId, data) {
  if (!userId || !data || typeof data !== 'object') return;
  const compactList = (arr) =>
    (Array.isArray(arr) ? arr.slice(0, 25) : []).map((c) => ({
      id: c.id,
      type: c.type,
      name: c.name,
      avatar: c.avatar || c.photoURL || null,
      photoURL: c.photoURL || null,
      preview: typeof c.preview === 'string' ? c.preview : '',
      attachmentType: c.attachmentType ?? null,
      isOwnLastMessage: Boolean(c.isOwnLastMessage),
      lastMessageRead: Boolean(c.lastMessageRead),
      lastMessageDelivered: Boolean(c.lastMessageDelivered),
      time: c.time || '',
      unread: Number(c.unread ?? c.unreadCount) || 0,
      muted: Boolean(c.muted ?? c.isMuted),
      pinned: Boolean(c.pinned ?? c.isPinned),
      category: c.category || 'personal',
      activeDot: Boolean(c.activeDot),
      participantCount: Number(c.participantCount) || (Array.isArray(c.participants) ? c.participants.length : 2),
      verified: Boolean(c.verified),
      peerId: c.peerId || null,
      peerLevel: c.peerLevel ?? null,
      peerRank: c.peerRank ?? null,
      isAd: Boolean(c.isAd),
      ctaText: c.isAd ? (c.ctaText || null) : undefined,
      clickUrl: c.isAd ? (c.clickUrl || null) : undefined,
      _adData: c.isAd ? (c._adData || null) : undefined,
      participants: Array.isArray(c.participants) ? c.participants : [],
      participantInfo: c.participantInfo || {},
      lastMessage: c.lastMessage || null,
      lastMessageAt: c.lastMessageAt instanceof Date ? c.lastMessageAt.toISOString() : c.lastMessageAt || null,
      lastActivityMs: Number(c.lastActivityMs) || 0,
      lastRead: serializeTimestampMap(c.lastRead),
      lastDelivered: serializeTimestampMap(c.lastDelivered),
      unreadCount: c.unreadCount ?? 0,
      unreadCounts: c.unreadCounts || null,
      isMuted: Boolean(c.isMuted ?? c.muted),
      isPinned: Boolean(c.isPinned ?? c.pinned),
      isArchived: Boolean(c.isArchived ?? c.category === 'archived'),
      isRequest: Boolean(c.isRequest),
      mutedBy: c.mutedBy || null,
      pinnedBy: c.pinnedBy || null,
      archivedBy: c.archivedBy || null,
    }));
  writeWarmJson(`${LOCAL_CONVS_WARM_PREFIX}${userId}`, {
    conversations: compactList(data.conversations),
    messageRequests: compactList(data.messageRequests),
  });
}

export function patchWarmConversationMeta(userId, conversationId, patch = {}) {
  if (!userId || !conversationId || !patch || typeof patch !== 'object') return;
  const warmConvs = readWarmConversations(userId);
  if (warmConvs && Array.isArray(warmConvs.conversations)) {
    let changed = false;
    const nextConvs = warmConvs.conversations.map((c) => {
      if (!c || c.id !== conversationId) return c;
      changed = true;
      return { ...c, ...patch };
    });
    if (changed) {
      writeWarmConversations(userId, {
        conversations: nextConvs,
        messageRequests: Array.isArray(warmConvs.messageRequests) ? warmConvs.messageRequests : [],
      });
    }
  }
  const warmThread = readWarmThread(userId, conversationId);
  if (warmThread?.conversation) {
    writeWarmThread(userId, conversationId, {
      ...warmThread,
      conversation: {
        ...warmThread.conversation,
        ...patch,
      },
    });
  }
}

/** Synchronous, uid-scoped warm Call History cache */
export function readWarmCallHistory(userId) {
  if (!userId) return null;
  const cached = readWarmJson(`${LOCAL_CALLS_WARM_PREFIX}${userId}`, SHORT_WARM_TTL_MS);
  return Array.isArray(cached) ? cached : null;
}

export function writeWarmCallHistory(userId, calls) {
  if (!userId || !Array.isArray(calls)) return;
  const compact = calls.slice(0, 30).map((c) => ({
    id: c.id,
    conversationId: c.conversationId || null,
    callerId: c.callerId || null,
    callerName: c.callerName || null,
    callerPhoto: c.callerPhoto || null,
    calleeIds: Array.isArray(c.calleeIds) ? c.calleeIds : [],
    participants: Array.isArray(c.participants) ? c.participants : [],
    callType: c.callType || 'audio',
    isGroup: Boolean(c.isGroup),
    status: c.status || 'ended',
    durationSeconds: Number(c.durationSeconds || 0),
    initiatedAt: c.initiatedAt || null,
    endedAt: c.endedAt || null,
    createdAt: c.createdAt || null,
  }));
  writeWarmJson(`${LOCAL_CALLS_WARM_PREFIX}${userId}`, compact);
}

export function patchWarmConversationUnread(userId, conversationId, unreadCount = 0) {
  if (!userId || !conversationId) return;
  const warm = readWarmConversations(userId);
  if (!warm || !Array.isArray(warm.conversations)) return;
  let changed = false;
  const updateList = (list) =>
    (Array.isArray(list) ? list : []).map((c) => {
      if (!c || c.id !== conversationId) return c;
      changed = true;
      return {
        ...c,
        unread: unreadCount,
        unreadCount,
        lastRead: {
          ...(c.lastRead || {}),
          [userId]: Date.now(),
        },
      };
    });
  const nextConvs = updateList(warm.conversations);
  const nextReqs = updateList(warm.messageRequests);
  if (changed) {
    writeWarmConversations(userId, {
      conversations: nextConvs,
      messageRequests: nextReqs,
    });
  }
}

export function patchWarmConversationPreview(
  userId,
  conversationId,
  { preview, type = 'text', senderId = null, timestamp = null, moveToTop = true } = {}
) {
  if (!userId || !conversationId) return;
  const warm = readWarmConversations(userId);
  if (!warm || !Array.isArray(warm.conversations)) return;
  const idx = warm.conversations.findIndex((c) => c.id === conversationId);
  if (idx < 0) return;

  const target = warm.conversations[idx];
  const tsDate = timestamp ? new Date(timestamp) : new Date();
  const tsMs = !Number.isNaN(tsDate.getTime()) ? tsDate.getTime() : Date.now();
  const formattedTime = !Number.isNaN(tsDate.getTime())
    ? tsDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : target.time;
  const nextItem = {
    ...target,
    preview: typeof preview === 'string' ? preview : target.preview,
    attachmentType: type && type !== 'text' ? type : (type === 'text' ? null : target.attachmentType),
    time: formattedTime,
    lastMessageAt: !Number.isNaN(tsDate.getTime()) ? tsDate.toISOString() : target.lastMessageAt,
    lastActivityMs: tsMs,
    isOwnLastMessage: senderId ? senderId === userId : true,
    lastMessageRead: false,
    lastMessageDelivered: false,
    unread: 0,
    unreadCount: 0,
  };
  const reordered = moveToTop
    ? [nextItem, ...warm.conversations.slice(0, idx), ...warm.conversations.slice(idx + 1)]
    : warm.conversations.map((c, i) => (i === idx ? nextItem : c));
  writeWarmConversations(userId, {
    conversations: reordered,
    messageRequests: Array.isArray(warm.messageRequests) ? warm.messageRequests : [],
  });
}

/** Synchronous, uid-scoped warm thread cache (metadata + lightweight last 25 messages) */
export function readWarmThread(userId, conversationId) {
  if (!userId || !conversationId) return null;
  return readWarmJson(`${LOCAL_MSGS_WARM_PREFIX}${userId}_${conversationId}`, SHORT_WARM_TTL_MS);
}

export function writeWarmThread(userId, conversationId, data) {
  if (!userId || !conversationId || !data || typeof data !== 'object') return;
  const compactMsgs = (Array.isArray(data.messages) ? data.messages : [])
    .filter((m) => !isMessageExpired(m))
    .slice(-25)
    .map((m) => ({
    id: m.id,
    senderId: m.senderId,
    type: m.type,
    content: typeof m.content === 'string' ? m.content.slice(0, 1200) : m.content,
    media: m.media ?? null,
    mediaURL: m.mediaURL || m.media?.url || null,
    thumbnailUrl: m.thumbnailUrl || m.media?.thumbnailUrl || null,
    reactions: m.reactions || null,
    replyTo: m.replyTo || null,
    status: m.status || 'sent',
    createdAt: m.createdAt instanceof Date ? m.createdAt.toISOString() : m.createdAt || null,
    editedAt: m.editedAt instanceof Date ? m.editedAt.toISOString() : m.editedAt || null,
    isEdited: Boolean(m.isEdited),
    isDeleted: Boolean(m.isDeleted),
    deletedForEveryone: Boolean(m.deletedForEveryone),
    readBy: Array.isArray(m.readBy) ? m.readBy : undefined,
    deliveredTo: Array.isArray(m.deliveredTo) ? m.deliveredTo : undefined,
    ttlExpiresAt: m.ttlExpiresAt instanceof Date ? m.ttlExpiresAt.toISOString() : m.ttlExpiresAt || null,
  }));
  writeWarmJson(`${LOCAL_MSGS_WARM_PREFIX}${userId}_${conversationId}`, {
    conversation: data.conversation || null,
    messages: compactMsgs,
  });
}

export function removeWarmThread(userId, conversationId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId || !conversationId) return;
  try {
    window.localStorage.removeItem(`${LOCAL_MSGS_WARM_PREFIX}${userId}_${conversationId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:1825')(error); /* ignore */ }
}

/** Synchronous, uid-scoped warm Notifications cache */
export function readWarmNotifications(userId) {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_NOTIFS_WARM_PREFIX}${userId}`, SHORT_WARM_TTL_MS);
}

export function writeWarmNotifications(userId, data) {
  if (!userId || !data || typeof data !== 'object') return;
  writeWarmJson(`${LOCAL_NOTIFS_WARM_PREFIX}${userId}`, {
    notifications: Array.isArray(data.notifications) ? data.notifications.slice(0, 35) : [],
    requests: Array.isArray(data.requests) ? data.requests.slice(0, 20) : [],
    followRequests: Array.isArray(data.followRequests) ? data.followRequests.slice(0, 20) : [],
  });
}

/** Synchronous, (viewerUid, targetUid)-scoped warm Connections cache */
export function readWarmConnections(viewerUid, targetUid) {
  if (!viewerUid || !targetUid) return null;
  return readWarmJson(`${LOCAL_CONNECTIONS_WARM_PREFIX}${viewerUid}_${targetUid}`, SHORT_WARM_TTL_MS);
}

export function writeWarmConnections(viewerUid, targetUid, data) {
  if (!viewerUid || !targetUid || !data || typeof data !== 'object') return;
  writeWarmJson(`${LOCAL_CONNECTIONS_WARM_PREFIX}${viewerUid}_${targetUid}`, data);
}

/** Synchronous, uid-scoped warm Settings cache */
export function readWarmSettings(userId) {
  if (!userId) return null;
  return readWarmJson(`${LOCAL_SETTINGS_WARM_PREFIX}${userId}`, WARM_TTL_MS);
}

export function writeWarmSettings(userId, settings) {
  if (!userId || !settings || typeof settings !== 'object') return;
  writeWarmJson(`${LOCAL_SETTINGS_WARM_PREFIX}${userId}`, settings);
}

export function removeWarmSettings(userId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return;
  try {
    window.localStorage.removeItem(`${LOCAL_SETTINGS_WARM_PREFIX}${userId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:1869')(error); /* ignore */ }
}

/** Synchronous, uid-scoped warm Admin status cache */
export function readWarmAdminStatus(userId) {
  if (!userId) return null;
  const val = readWarmJson(`${LOCAL_ADMIN_WARM_PREFIX}${userId}`, SHORT_WARM_TTL_MS);
  return typeof val === 'boolean' ? val : null;
}

export function writeWarmAdminStatus(userId, isAdmin) {
  if (!userId || typeof isAdmin !== 'boolean') return;
  writeWarmJson(`${LOCAL_ADMIN_WARM_PREFIX}${userId}`, isAdmin);
}

/** Synchronous, uid-scoped warm navigation badge cache */
export function readWarmNavBadges(userId) {
  if (!userId) return null;
  const cached = readWarmJson(`${LOCAL_NAV_BADGES_WARM_PREFIX}${userId}`, SHORT_WARM_TTL_MS);
  if (!cached || typeof cached !== 'object') return null;
  return {
    messages: Math.max(0, Number(cached.messages) || 0),
    notifications: Math.max(0, Number(cached.notifications) || 0),
    network: Math.max(0, Number(cached.network) || 0),
    home: Math.max(0, Number(cached.home) || 0),
    vibes: Math.max(0, Number(cached.vibes) || 0),
    profile: Math.max(0, Number(cached.profile) || 0),
  };
}

export function writeWarmNavBadges(userId, badges) {
  if (!userId || !badges || typeof badges !== 'object') return;
  writeWarmJson(`${LOCAL_NAV_BADGES_WARM_PREFIX}${userId}`, {
    messages: Math.max(0, Number(badges.messages) || 0),
    notifications: Math.max(0, Number(badges.notifications) || 0),
    network: Math.max(0, Number(badges.network) || 0),
    home: Math.max(0, Number(badges.home) || 0),
    vibes: Math.max(0, Number(badges.vibes) || 0),
    profile: Math.max(0, Number(badges.profile) || 0),
  });
}

/** Synchronous, uid-scoped warm Analytics cache so Profile views/reach/dashboard paint at Frame 1. */
export function readWarmAnalytics(userId, timeframe = '30d') {
  if (!userId) return null;
  const tf = String(timeframe || '30d').trim() || '30d';
  return readWarmJson(`${LOCAL_ANALYTICS_WARM_PREFIX}${userId}_${tf}`, ANALYTICS_WARM_TTL_MS);
}

export function writeWarmAnalytics(userId, timeframe = '30d', data) {
  if (!userId || !data || typeof data !== 'object') return;
  const tf = String(timeframe || '30d').trim() || '30d';
  writeWarmJson(`${LOCAL_ANALYTICS_WARM_PREFIX}${userId}_${tf}`, {
    ...data,
    dailyStats: Array.isArray(data.dailyStats) ? data.dailyStats.slice(-90) : [],
    topPosts: Array.isArray(data.topPosts)
      ? data.topPosts.slice(0, 10).map((p) => ({
          id: p?.id,
          type: p?.type,
          content: typeof p?.content === 'string' ? p.content.slice(0, 180) : '',
          likes: p?.likes,
          comments: p?.comments,
          shares: p?.shares,
          views: p?.views,
          engagement: p?.engagement,
          createdAt: p?.createdAt,
        }))
      : [],
  });
}

/** Synchronous, uid-scoped warm safety graph cache (blocks + reverse blocks + mutes + restricts). */
export function readWarmSafetyGraphWithMeta(userId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return null;
  const key = `${LOCAL_GRAPH_WARM_PREFIX}${userId}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      window.localStorage.removeItem(key);
      return null;
    }
    if (parsed.v != null && parsed.v < WARM_CACHE_SCHEMA_VERSION) {
      window.localStorage.removeItem(key);
      return null;
    }
    const ageMs = Math.max(0, Date.now() - (Number(parsed.ts) || 0));
    if (ageMs > SAFETY_GRAPH_WARM_TTL_MS || !parsed.data || typeof parsed.data !== 'object') {
      window.localStorage.removeItem(key);
      return null;
    }
    return { data: parsed.data, ts: Number(parsed.ts) || 0, ageMs };
  } catch {
    try { window.localStorage.removeItem(key); } catch (error) { logIgnored('src/utils/localContentCache.js:1963')(error); /* ignore */ }
    return null;
  }
}

export function readWarmSafetyGraph(userId) {
  return readWarmSafetyGraphWithMeta(userId)?.data ?? null;
}

export function writeWarmSafetyGraph(userId, data) {
  if (!userId || !data || typeof data !== 'object') return;
  const trimList = (arr) => (Array.isArray(arr) ? arr.filter(Boolean).slice(0, 500) : []);
  writeWarmJson(`${LOCAL_GRAPH_WARM_PREFIX}${userId}`, {
    blockedIds: trimList(data.blockedIds),
    blockedByIds: trimList(data.blockedByIds),
    mutedIds: trimList(data.mutedIds),
    restrictedIds: trimList(data.restrictedIds),
  });
}

export function invalidateWarmSafetyGraph(userId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return;
  try {
    window.localStorage.removeItem(`${LOCAL_GRAPH_WARM_PREFIX}${userId}`);
  } catch (error) { logIgnored('src/utils/localContentCache.js:1987')(error); /* ignore */ }
}

/** Atomically patches an individual safety edge inside the warm safety graph without discarding siblings. */
export function patchWarmSafetyGraph(
  userId,
  { addBlocked, removeBlocked, addBlockedBy, removeBlockedBy, addMuted, removeMuted, addRestricted, removeRestricted } = {}
) {
  if (!userId) return;
  const existing = readWarmSafetyGraph(userId);
  if (!existing || typeof existing !== 'object') return;
  const applyOp = (list, addId, removeId) => {
    const set = new Set(Array.isArray(list) ? list : []);
    if (addId) set.add(addId);
    if (removeId) set.delete(removeId);
    return [...set];
  };
  writeWarmSafetyGraph(userId, {
    blockedIds: applyOp(existing.blockedIds, addBlocked, removeBlocked),
    blockedByIds: applyOp(existing.blockedByIds, addBlockedBy, removeBlockedBy),
    mutedIds: applyOp(existing.mutedIds, addMuted, removeMuted),
    restrictedIds: applyOp(existing.restrictedIds, addRestricted, removeRestricted),
  });
}

/**
 * Reads the device-local like set for one account.
 *
 * The registry is keyed by uid (`{ [uid]: { [postId]: true } }`) so a like on a
 * shared device never bleeds into the next signed-in account. The legacy flat
 * shape (`{ [postId]: true }`) is still tolerated and folded under `userId` so
 * pre-existing devices keep their likes.
 */
export function readLocalLikes(userId) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LOCAL_LIKES_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object') return {};
    const scoped = parsed[userId];
    if (scoped && typeof scoped === 'object') return scoped;
    // Legacy flat map: adopt it for this user on first read.
    const isLegacyFlat = Object.values(parsed).every((v) => v === true);
    return isLegacyFlat ? parsed : {};
  } catch {
    return {};
  }
}

/** Persists one account's like set, leaving other accounts' sets intact. */
export function writeLocalLikes(userId, likes) {
  if (typeof window === 'undefined' || !window.localStorage || !userId) return;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LOCAL_LIKES_KEY) || '{}');
    const all = parsed && typeof parsed === 'object' ? parsed : {};
    all[userId] = likes || {};
    window.localStorage.setItem(LOCAL_LIKES_KEY, JSON.stringify(all));
  } catch (error) { logIgnored('src/utils/localContentCache.js:2043')(error); /* device-local cache is best-effort */ }
}

/** Toggles a single post's like for one account. */
export function setLocalLike(userId, postId, liked) {
  if (!userId || !postId) return;
  const likes = { ...readLocalLikes(userId) };
  if (liked) likes[postId] = true;
  else delete likes[postId];
  writeLocalLikes(userId, likes);
}

/**
 * Removes every device-local content cache. Safe to call when storage is
 * unavailable (SSR / privacy mode) — it is a no-op there.
 */
export const LOCAL_REACTION_PREFIX = 'arvdoul_reaction_';

const WARM_PREFIXES_TO_PURGE = [
  LOCAL_COMMENTS_PREFIX,
  LOCAL_FEED_WARM_PREFIX,
  LOCAL_REACTION_PREFIX,
  LOCAL_PROFILE_WARM_PREFIX,
  LOCAL_SPARKS_WARM_PREFIX,
  LOCAL_STORIES_WARM_PREFIX,
  LOCAL_CONVS_WARM_PREFIX,
  LOCAL_MSGS_WARM_PREFIX,
  LOCAL_NOTIFS_WARM_PREFIX,
  LOCAL_CONNECTIONS_WARM_PREFIX,
  LOCAL_SETTINGS_WARM_PREFIX,
  LOCAL_ADMIN_WARM_PREFIX,
  LOCAL_GRAPH_WARM_PREFIX,
  LOCAL_ANALYTICS_WARM_PREFIX,
  LOCAL_NAV_BADGES_WARM_PREFIX,
  LOCAL_PUBLIC_PROFILE_WARM_PREFIX,
  LOCAL_PROFILE_POSTS_WARM_PREFIX,
  LOCAL_COMMENTS_WARM_PREFIX,
  LOCAL_CALLS_WARM_PREFIX,
  LOCAL_COMMUNITY_WARM_PREFIX,
  LOCAL_COMMUNITIES_WARM_PREFIX,
  LOCAL_EVENT_WARM_PREFIX,
  LOCAL_EVENTS_WARM_PREFIX,
  LOCAL_RELATIONSHIP_WARM_PREFIX,
  LOCAL_ECONOMY_WARM_PREFIX,
  LOCAL_SEARCH_WARM_PREFIX,
  LOCAL_SAVED_WARM_PREFIX,
  LOCAL_MARKETPLACE_WARM_PREFIX,
  LOCAL_SPACES_WARM_PREFIX,
  'arvdoul_polls_warm_',
  COMMENT_DRAFT_PREFIX,
  'arvdoul_coins_',
];

// zustand `persist` stores write un-scoped localStorage keys (they hold the
// previous account's search history and video state), so they must be removed on
// sign-out like every warm-cache namespace. Kept exported so a guard can assert
// that every `persist({ name: 'arvdoul-…' })` store is listed here.
export const PERSISTED_STORE_KEYS = ['arvdoul-search-store', 'arvdoul-video-store'];

// Uid-scoped helpers outside the warm-cache namespaces (coin/ad caches, daily
// login marks, per-post composer prefs, chat recents). They are keyed per
// account so they cannot leak into the next session's *reads*, but the previous
// account's data still sits on a shared device until something clears it.
const UID_SCOPED_LOCAL_PREFIXES = [
  'arvdoul_active_day_',
  'arvdoul_ai_usage_logs_',
  'arvdoul_daily_login',
  'arvdoul_follower_snap_',
  'arvdoul_hidden_ads_',
  'arvdoul_iv_',
  'arvdoul_notif_unread_adjustment_',
  'arvdoul_reaction_',
  'arvdoul_shared_posts_',
  'arvdoul:chat:recent_emojis:',
  'arvdoul:chat:recent_reactions:',
  'arvdoul_composer_',
  'arvdoul_seen_profile_views',
  'lastAdImpression_',
  'verified_',
];

export function purgeDeviceLocalContent() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const storage = window.localStorage;
  storage.removeItem(LOCAL_POSTS_KEY);
  storage.removeItem(LOCAL_LIKES_KEY);
  storage.removeItem(COMMENTS_STORE_KEY);
  for (const key of PERSISTED_STORE_KEYS) storage.removeItem(key);
  const prefixedKeys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && (WARM_PREFIXES_TO_PURGE.some((prefix) => key.startsWith(prefix))
      || UID_SCOPED_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix)))) {
      prefixedKeys.push(key);
    }
  }
  for (const key of prefixedKeys) storage.removeItem(key);

  if (typeof indexedDB !== 'undefined') {
    Promise.resolve(deleteDB(COMMENTS_OFFLINE_DB_NAME)).catch(logIgnored('src/utils/localContentCache.js:925'));
    Promise.resolve(deleteDB(FEED_CACHE_DB_NAME)).catch(logIgnored('src/utils/localContentCache.js:926'));
    // Account-scoped localforage records (AI usage/budget, marketplace orders,
    // poll vote history) are not in localStorage. Leave them behind and the next
    // account on a shared device inherits the previous account's data.
    Promise.resolve()
      .then(async () => {
        const { default: localforage } = await import('localforage');
        const keys = await localforage.keys();
        await Promise.all(keys
          .filter((key) => key.startsWith('arvdoul_ai_usage_logs_')
            || key.startsWith('arvdoul_marketplace_orders_')
            || key.startsWith('arvdoul_polls_voted_history_'))
          .map((key) => localforage.removeItem(key)));
      })
      .catch(logIgnored('src/utils/localContentCache.js:localforage-purge'));
  }
}

/**
 * Scrubs all IndexedDB composer records belonging to a departing user (plus any
 * legacy unscoped entries). Lives in utils/ so AuthContext can purge without
 * cross-layer imports from screens/.
 */
export async function purgeCreatePostStorageForOwner(ownerUid) {
  if (!ownerUid || typeof indexedDB === 'undefined') return;
  try {
    const db = await openDB(CREATE_POST_DB_NAME, CREATE_POST_DB_VERSION, {
      allowDowngrade: true,
    });
    for (const storeName of CREATE_POST_STORES_TO_SCRUB) {
      if (!db.objectStoreNames.contains(storeName)) continue;
      const rows = await db.getAll(storeName);
      for (const row of rows) {
        if (!row?.ownerUid || row.ownerUid === ownerUid) {
          const key = storeName === 'blob_hashes' ? row.hash : row.id;
          if (key !== undefined) await db.delete(storeName, key);
        }
      }
    }
    db.close();
  } catch (err) {
    __log.warn('[CreatePost] UID storage purge failed:', err?.message);
  }

  try {
    await deleteDB(LEGACY_UPLOAD_QUEUE_DB);
  } catch (err) {
    __log.warn('[CreatePost] Legacy upload DB cleanup note:', err?.message);
  }
}

export async function purgeVideoProjectsForOwner(ownerUid) {
  if (!ownerUid || typeof window === 'undefined' || !window.localStorage) return 0;
  let removed = 0;
  const storage = window.localStorage;
  const mediaKeysToDrop = [];
  const scopedKey = `arvdoul_video_projects_v1_${ownerUid}`;
  try {
    const rawScoped = storage.getItem(scopedKey);
    if (rawScoped) {
      const parsed = JSON.parse(rawScoped);
      if (Array.isArray(parsed)) {
        removed += parsed.length || 1;
        parsed.forEach((p) => {
          if (Array.isArray(p?.mediaKeys)) mediaKeysToDrop.push(...p.mediaKeys);
        });
      } else {
        removed += 1;
      }
      storage.removeItem(scopedKey);
    }
  } catch {
    storage.removeItem(scopedKey);
    removed += 1;
  }

  const legacyKey = 'arvdoul_video_projects_v1';
  try {
    const rawLegacy = storage.getItem(legacyKey);
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy);
      if (Array.isArray(parsed)) {
        const kept = [];
        for (const p of parsed) {
          if (!p?.ownerUid || p.ownerUid === ownerUid) {
            removed += 1;
            if (Array.isArray(p?.mediaKeys)) mediaKeysToDrop.push(...p.mediaKeys);
          } else {
            kept.push(p);
          }
        }
        if (kept.length === 0) storage.removeItem(legacyKey);
        else if (kept.length !== parsed.length) storage.setItem(legacyKey, JSON.stringify(kept));
      }
    }
  } catch (error) { logIgnored('src/utils/localContentCache.js:2222')(error);
    /* ignore corrupt legacy store */
  }

  if (mediaKeysToDrop.length > 0 && typeof indexedDB !== 'undefined') {
    try {
      const { default: localforage } = await import('localforage');
      await Promise.all(
        mediaKeysToDrop.filter(Boolean).map((k) =>
          localforage.removeItem(k).catch(logIgnored('localContentCache:purgeVideoMediaKey'))
        )
      );
    } catch (err) {
      logIgnored('localContentCache:purgeVideoMedia')(err);
    }
  }
  return removed;
}

export default {
  sweepStaleWarmCaches,
  purgeDeviceLocalContent,
  purgeCreatePostStorageForOwner,
  purgeVideoProjectsForOwner,
  LOCAL_POSTS_KEY,
  LOCAL_COMMENTS_PREFIX,
  LOCAL_LIKES_KEY,
  LOCAL_FEED_WARM_PREFIX,
  LOCAL_PROFILE_WARM_PREFIX,
  LOCAL_SPARKS_WARM_PREFIX,
  LOCAL_STORIES_WARM_PREFIX,
  LOCAL_CONVS_WARM_PREFIX,
  LOCAL_MSGS_WARM_PREFIX,
  LOCAL_NOTIFS_WARM_PREFIX,
  LOCAL_CONNECTIONS_WARM_PREFIX,
  LOCAL_SETTINGS_WARM_PREFIX,
  LOCAL_ADMIN_WARM_PREFIX,
  LOCAL_GRAPH_WARM_PREFIX,
  LOCAL_ANALYTICS_WARM_PREFIX,
  LOCAL_NAV_BADGES_WARM_PREFIX,
  LOCAL_PUBLIC_PROFILE_WARM_PREFIX,
  LOCAL_PROFILE_POSTS_WARM_PREFIX,
  LOCAL_COMMENTS_WARM_PREFIX,
  LOCAL_CALLS_WARM_PREFIX,
  LOCAL_COMMUNITY_WARM_PREFIX,
  LOCAL_COMMUNITIES_WARM_PREFIX,
  LOCAL_EVENT_WARM_PREFIX,
  LOCAL_EVENTS_WARM_PREFIX,
  LOCAL_RELATIONSHIP_WARM_PREFIX,
  LOCAL_ECONOMY_WARM_PREFIX,
  LOCAL_SEARCH_WARM_PREFIX,
  LOCAL_SAVED_WARM_PREFIX,
  LOCAL_MARKETPLACE_WARM_PREFIX,
  LOCAL_SPACES_WARM_PREFIX,
  readWarmCommunity,
  writeWarmCommunity,
  removeWarmCommunity,
  readWarmCommunities,
  writeWarmCommunities,
  removeWarmCommunities,
  readWarmEvent,
  writeWarmEvent,
  removeWarmEvent,
  readWarmEvents,
  writeWarmEvents,
  removeWarmEvents,
  readWarmRelationship,
  writeWarmRelationship,
  invalidateWarmRelationship,
  invalidateWarmRelationshipsForTarget,
  invalidateWarmRelationshipsForUser,
  readWarmEconomy,
  writeWarmEconomy,
  readWarmSearch,
  writeWarmSearch,
  removeWarmSearch,
  readWarmSaved,
  writeWarmSaved,
  patchWarmSaved,
  removeWarmSaved,
  readWarmMarketplace,
  writeWarmMarketplace,
  removeWarmMarketplace,
  readWarmSpaces,
  writeWarmSpaces,
  removeWarmSpaces,
  readWarmAnalytics,
  writeWarmAnalytics,
  readWarmNavBadges,
  writeWarmNavBadges,
  readWarmProfile,
  writeWarmProfile,
  patchWarmProfile,
  readWarmPublicProfile,
  writeWarmPublicProfile,
  invalidateWarmPublicProfilesForTarget,
  readWarmProfilePosts,
  writeWarmProfilePosts,
  readWarmComments,
  writeWarmComments,
  readWarmFeed,
  writeWarmFeed,
  patchWarmFeedPost,
  removeWarmFeedPost,
  invalidateWarmFeedsForAuthor,
  invalidateWarmConnections,
  patchWarmConnectionsFollow,
  getLocalComments,
  saveLocalComment,
  removeLocalComment,
  readWarmSparks,
  writeWarmSparks,
  readWarmStories,
  writeWarmStories,
  removeWarmStories,
  readWarmConversations,
  writeWarmConversations,
  patchWarmConversationPreview,
  patchWarmConversationMeta,
  readWarmCallHistory,
  writeWarmCallHistory,
  readWarmThread,
  writeWarmThread,
  removeWarmThread,
  readWarmNotifications,
  writeWarmNotifications,
  readWarmConnections,
  writeWarmConnections,
  readWarmSettings,
  writeWarmSettings,
  removeWarmSettings,
  readWarmAdminStatus,
  writeWarmAdminStatus,
  readWarmSafetyGraphWithMeta,
  readWarmSafetyGraph,
  writeWarmSafetyGraph,
  patchWarmSafetyGraph,
  invalidateWarmSafetyGraph,
  readLocalLikes,
  writeLocalLikes,
  setLocalLike,
};
