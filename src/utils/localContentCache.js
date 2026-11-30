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

function readWarmJson(key, maxAgeMs = WARM_TTL_MS) {
  if (typeof window === 'undefined' || !window.localStorage || !key) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - (parsed.ts || 0) > maxAgeMs) return null;
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

function writeWarmJson(key, data) {
  if (typeof window === 'undefined' || !window.localStorage || !key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch { /* device-local cache is best-effort */ }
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
  const compact = {
    uid: profile.uid || profile.id || userId,
    id: profile.id || profile.uid || userId,
    displayName: profile.displayName || null,
    firstName: profile.firstName || null,
    lastName: profile.lastName || null,
    username: profile.username || null,
    photoURL: profile.photoURL || null,
    coverPhoto: profile.coverPhoto || null,
    bio: typeof profile.bio === 'string' ? profile.bio : '',
    tagline: typeof profile.tagline === 'string' ? profile.tagline : '',
    location: typeof profile.location === 'string' ? profile.location : '',
    locationPrivacy: profile.locationPrivacy || 'public',
    website: typeof profile.website === 'string' ? profile.website : '',
    pronouns: typeof profile.pronouns === 'string' ? profile.pronouns : '',
    profession: typeof profile.profession === 'string' ? profile.profession : '',
    education: typeof profile.education === 'string' ? profile.education : '',
    gender: typeof profile.gender === 'string' ? profile.gender : '',
    links: Array.isArray(profile.links) ? profile.links : [],
    defaultTab: profile.defaultTab || 'posts',
    verified: Boolean(profile.verified || profile.isVerified),
    isVerified: Boolean(profile.isVerified || profile.verified),
    isProfileComplete: Boolean(profile.isProfileComplete || profile.profileCompletedAt),
    profileCompletedAt: profile.profileCompletedAt || null,
    accountStatus: profile.accountStatus || 'active',
    authProvider: profile.authProvider || null,
    xp: Number(profile.xp) || 0,
    level: Number(profile.level) || 1,
    coins: Number(profile.coins) || 0,
    followersCount: Number(profile.followersCount) || 0,
    followingCount: Number(profile.followingCount) || 0,
    postsCount: Number(profile.postsCount) || 0,
    activeTitle: profile.activeTitle ?? null,
    isCreator: Boolean(profile.isCreator),
    isRoyal: Boolean(profile.isRoyal),
    isPrivate: Boolean(profile.isPrivate),
    privacy: profile.privacy || null,
    lastActiveDay: profile.lastActiveDay || null,
  };
  writeWarmJson(`${LOCAL_PROFILE_WARM_PREFIX}${userId}`, compact);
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
      if (!parsed || !Array.isArray(parsed.posts)) return null;
      if (Date.now() - (parsed.ts || 0) > WARM_TTL_MS) return null;
      return parsed.posts;
    } catch {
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
  try {
    const compact = posts.slice(0, 12).map((p) => ({
      id: p.id,
      type: p.type,
      content: p.content,
      media: Array.isArray(p.media) ? p.media.slice(0, 2).map((m) => ({ type: m.type, url: m.url, thumbnail: m.thumbnail })) : [],
      authorId: p.authorId,
      authorName: p.authorName,
      authorUsername: p.authorUsername,
      authorPhoto: p.authorPhoto,
      stats: p.stats ? { likes: p.stats.likes, comments: p.stats.comments, shares: p.stats.shares } : {},
      createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
      rankingMetadata: p.rankingMetadata ?? null,
    }));
    const payload = JSON.stringify({ ts: Date.now(), posts: compact });
    window.localStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}${userId}_${safeTab}`, payload);
    if (safeTab === 'foryou') {
      window.localStorage.setItem(`${LOCAL_FEED_WARM_PREFIX}${userId}`, payload);
    }
  } catch { /* device-local cache is best-effort */ }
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

/** Synchronous, uid-scoped warm Messaging inbox cache */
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
      participants: Array.isArray(c.participants) ? c.participants : [],
      participantInfo: c.participantInfo || {},
      lastMessage: c.lastMessage || null,
      lastMessageAt: c.lastMessageAt instanceof Date ? c.lastMessageAt.toISOString() : c.lastMessageAt || null,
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

/** Synchronous, uid-scoped warm thread cache (metadata + lightweight last 25 messages) */
export function readWarmThread(userId, conversationId) {
  if (!userId || !conversationId) return null;
  return readWarmJson(`${LOCAL_MSGS_WARM_PREFIX}${userId}_${conversationId}`, SHORT_WARM_TTL_MS);
}

export function writeWarmThread(userId, conversationId, data) {
  if (!userId || !conversationId || !data || typeof data !== 'object') return;
  const compactMsgs = (Array.isArray(data.messages) ? data.messages.slice(-25) : []).map((m) => ({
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
  } catch { /* ignore */ }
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
  } catch { /* ignore */ }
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
  } catch { /* device-local cache is best-effort */ }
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
];

export function purgeDeviceLocalContent() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const storage = window.localStorage;
  storage.removeItem(LOCAL_POSTS_KEY);
  storage.removeItem(LOCAL_LIKES_KEY);
  const prefixedKeys = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && WARM_PREFIXES_TO_PURGE.some((prefix) => key.startsWith(prefix))) {
      prefixedKeys.push(key);
    }
  }
  for (const key of prefixedKeys) storage.removeItem(key);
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
    console.warn('[CreatePost] UID storage purge failed:', err?.message);
  }

  try {
    await deleteDB(LEGACY_UPLOAD_QUEUE_DB);
  } catch (err) {
    console.warn('[CreatePost] Legacy upload DB cleanup note:', err?.message);
  }
}

export default {
  purgeDeviceLocalContent,
  purgeCreatePostStorageForOwner,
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
  readWarmProfile,
  writeWarmProfile,
  readWarmFeed,
  writeWarmFeed,
  readWarmSparks,
  writeWarmSparks,
  readWarmStories,
  writeWarmStories,
  readWarmConversations,
  writeWarmConversations,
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
  readLocalLikes,
  writeLocalLikes,
  setLocalLike,
};
