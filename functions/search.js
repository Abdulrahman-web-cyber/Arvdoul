// functions/search.js — real-time Algolia indexing
//
// Firestore triggers for users, posts, and videos keep Algolia in sync with
// partial updates, retries, and structured logging. Also provides a batch
// reindex function and a dead-letter queue for failed indexing. No reads
// inside loops; all writes are batched.
//
// Required configuration:
//   firebase functions:config:set algolia.app_id="YOUR_APP_ID" algolia.admin_key="YOUR_ADMIN_API_KEY"
//
// Required Algolia indices (create in dashboard):
//   - users
//   - posts
//   - videos
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { log, logger } = require('./logger');
const admin = require('firebase-admin');
const algoliasearch = require('algoliasearch');
const { getRuntimeConfig, getUserIdFromContext } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const { readMutualBlockIds, readAllEdgeIds } = require('./graphHelpers');

if (!admin.apps.length) {
  admin.initializeApp();
}

// ----------------------------------------------------------------------
//  ALGOLIA CLIENT & INDICES
// ----------------------------------------------------------------------
const ALGOLIA_APP_ID = getRuntimeConfig('ALGOLIA_APP_ID', 'algolia.app_id');
const ALGOLIA_ADMIN_KEY = getRuntimeConfig('ALGOLIA_ADMIN_KEY', 'algolia.admin_key');

let client = null;
let userIndex = null;
let postIndex = null;
let videoIndex = null;

if (ALGOLIA_APP_ID && ALGOLIA_ADMIN_KEY) {
  try {
    client = algoliasearch(ALGOLIA_APP_ID, ALGOLIA_ADMIN_KEY);
    userIndex = client.initIndex('users');
    postIndex = client.initIndex('posts');
    videoIndex = client.initIndex('videos');
  } catch (err) {
    logger.error('Algolia client initialization failed', { error: err.message });
  }
} else {
  logger.warn(
    'Missing Algolia configuration (algolia.app_id / algolia.admin_key). ' +
    'Real-time indexing is disabled. Set via firebase functions:config:set.'
  );
}

// ----------------------------------------------------------------------
//  STRUCTURED LOGGING
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  RETRY HELPER – exponential backoff with jitter, max 3 attempts
// ----------------------------------------------------------------------
const PAGE = 500;

async function saveOrDeleteWithRetry(operation, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await operation();
      return;
    } catch (error) {
      if (attempt === maxRetries) {
        log('error', 'Algolia operation failed after max retries', {
          error: error.message,
          attempt,
        });
        // Write to dead‑letter queue for manual recovery
        await admin.firestore().collection('algolia_dead_letter').add({
          error: error.message,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
          operation: operation.toString(),
        });
        return;
      }
      const delay = Math.pow(2, attempt) * 500 + Math.random() * 500;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// ----------------------------------------------------------------------
//  HELPER: convert Firestore Timestamp to Unix seconds (number)
// ----------------------------------------------------------------------
function toUnixTimestamp(timestamp) {
  if (timestamp && typeof timestamp.toMillis === 'function') {
    return Math.floor(timestamp.toMillis() / 1000);
  }
  if (timestamp instanceof Date) return Math.floor(timestamp.getTime() / 1000);
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
    return Math.floor(timestamp > 1e12 ? timestamp / 1000 : timestamp);
  }
  if (typeof timestamp === 'string') {
    const ms = new Date(timestamp).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
  }
  return 0;
}

// ----------------------------------------------------------------------
//  HELPER: build index records (shared by triggers and the full reindex so
//  the two can never drift)
// ----------------------------------------------------------------------
function isPostIndexable(data) {
  // A private account's post is readable only by approved followers, and every
  // feed query requires `authorIsPrivate === false`. Omitting the flag here left
  // those posts searchable by anyone.
  const expiresAt = toUnixTimestamp(data?.expiresAt);
  return Boolean(
    data
    && data.status === 'published'
    && data.visibility === 'public'
    && data.isDeleted !== true
    && data.authorIsPrivate === false
    && (!expiresAt || expiresAt * 1000 > Date.now())
  );
}

function buildPostRecord(postId, data) {
  let thumbnail = data.thumbnailUrl || null;
  if (!thumbnail && Array.isArray(data.media) && data.media.length > 0) {
    const first = data.media[0];
    thumbnail = typeof first === 'string'
      ? first
      : first?.thumbnailUrl || first?.url || first?.path || null;
  }
  const likeCount = data.stats?.likes || 0;
  const commentCount = data.stats?.comments || 0;
  const viewCount = data.stats?.views || 0;
  return {
    objectID: postId,
    content: data.content || data.description || data.title || '',
    title: data.title || null,
    type: data.type || 'post',
    subType: data.subType || null,
    authorId: data.authorId || null,
    authorIsPrivate: data.authorIsPrivate === true,
    mediaThumbnail: thumbnail,
    thumbnailUrl: thumbnail,
    muxPlaybackId: data.muxPlaybackId || null,
    duration: Number(data.duration) || 0,
    aspectRatio: data.aspectRatio || null,
    authorName: data.authorName || '',
    hashtags: data.hashtags || [],
    tags: data.tags || [],
    likeCount,
    commentCount,
    viewCount,
    engagementScore: likeCount * 2 + commentCount * 3 + viewCount * 0.2,
    personalizationScore: data.personalizationScore || 0,
    rankingScore: data.rankingScore || 0,
    // Search must be able to drop a record whose post expires between index
    // writes. The sweeper deletes it eventually; a stale Algolia record without
    // the timestamp was unfilterable and stayed searchable until then.
    expiresAt: data.expiresAt ? toUnixTimestamp(data.expiresAt) : null,
    createdAt: toUnixTimestamp(data.createdAt),
    updatedAt: toUnixTimestamp(data.updatedAt || data.createdAt),
  };
}

function isVideoIndexable(data) {
  // A private account's Sparks are readable only by approved followers. The
  // video record previously omitted the flag, so search served them to anyone.
  return Boolean(
    data
    && data.status === 'ready'
    && data.visibility === 'public'
    && data.isDeleted !== true
    && data.authorIsPrivate === false
  );
}

function buildVideoRecord(videoId, data) {
  const views = data.stats?.views || 0;
  const likes = data.stats?.likes || 0;
  return {
    objectID: videoId,
    type: 'video',
    title: data.title || 'Untitled',
    description: data.description || '',
    authorId: data.userId || data.authorId || data.creatorId || null,
    authorName: data.authorName || data.creatorName || data.creatorDisplayName || '',
    authorIsPrivate: data.authorIsPrivate === true,
    tags: data.tags || [],
    category: data.tags?.[0] || data.category || 'General',
    duration: data.duration || 0,
    views,
    likes,
    thumbnailUrl: data.thumbnailUrl || null,
    rankingScore: data.rankingScore || 0,
    engagementScore: views + likes * 5,
    createdAt: toUnixTimestamp(data.createdAt),
    updatedAt: toUnixTimestamp(data.updatedAt || data.createdAt),
  };
}

function buildUserRecord(userId, data) {
  // `profileInfo` is a real scope for the descriptive identity card. The
  // world-readable users doc still carries bio/location, but the search index
  // must not republish a FOLLOWERS/ONLY_ME value to anonymous search clients.
  const infoScope = data?.privacy?.profileInfo || data?.profile?.privacy?.profileInfo || 'EVERYONE';
  const infoPublic = infoScope === 'EVERYONE' || infoScope === 'everyone' || infoScope === 'public';
  return {
    objectID: userId,
    username: data.username || '',
    displayName: data.displayName || '',
    bio: infoPublic ? (data.bio || '') : '',
    photoURL: data.photoURL || null,
    followerCount: data.followerCount || 0,
    isVerified: !!data.isVerified,
    isCreator: !!data.isCreator,
    isPrivate: data.isPrivate === true,
    location: infoPublic ? (data.location || '') : '',
    createdAt: toUnixTimestamp(data.createdAt),
    updatedAt: toUnixTimestamp(data.updatedAt || data.createdAt),
  };
}

// ----------------------------------------------------------------------
//  1. indexUser – triggered on users/{userId}
// ----------------------------------------------------------------------
exports.indexUser = functions.firestore
  .document('users/{userId}')
  .onWrite(async (change, context) => {
    if (!client) return;

    const userId = context.params.userId;
    const afterData = change.after.exists ? change.after.data() : null;

    if (!afterData) {
      log('info', `Deleting user from Algolia: ${userId}`);
      await saveOrDeleteWithRetry(() => userIndex.deleteObject(userId));
      return;
    }

    const record = buildUserRecord(userId, afterData);

    log('info', `Saving user to Algolia (partial update): ${userId}`);
    await saveOrDeleteWithRetry(() =>
      userIndex.partialUpdateObject(record, { createIfNotExists: true })
    );
  });

// ----------------------------------------------------------------------
//  2. indexPost – triggered on posts/{postId}
// ----------------------------------------------------------------------
exports.indexPost = functions.firestore
  .document('posts/{postId}')
  .onWrite(async (change, context) => {
    if (!client) return;

    const postId = context.params.postId;
    const afterData = change.after.exists ? change.after.data() : null;

    if (!isPostIndexable(afterData)) {
      log('info', `Removing post from Algolia: ${postId}`);
      await saveOrDeleteWithRetry(() => postIndex.deleteObject(postId));
      return;
    }

    const record = buildPostRecord(postId, afterData);

    log('info', `Saving post to Algolia (partial update): ${postId}`);
    await saveOrDeleteWithRetry(() =>
      postIndex.partialUpdateObject(record, { createIfNotExists: true })
    );
  });

// ----------------------------------------------------------------------
//  3. indexVideo – triggered on videos/{videoId}
// ----------------------------------------------------------------------
exports.indexVideo = functions.firestore
  .document('videos/{videoId}')
  .onWrite(async (change, context) => {
    if (!client) return;

    const videoId = context.params.videoId;
    const afterData = change.after.exists ? change.after.data() : null;

    if (!isVideoIndexable(afterData)) {
      log('info', `Removing video from Algolia: ${videoId}`);
      await saveOrDeleteWithRetry(() => videoIndex.deleteObject(videoId));
      return;
    }

    const record = buildVideoRecord(videoId, afterData);

    log('info', `Saving video to Algolia (partial update): ${videoId}`);
    await saveOrDeleteWithRetry(() =>
      videoIndex.partialUpdateObject(record, { createIfNotExists: true })
    );
  });

// ----------------------------------------------------------------------
//  4. batchReindex – scheduled function to rebuild indices (every 24h)
// ----------------------------------------------------------------------
//
// Walk the WHOLE collection with a cursor. The previous version issued a single
// `.limit(500)` read per collection, so "reindex" only ever rebuilt the first
// 500 users/posts/videos — every document beyond that kept whatever Algolia had
// (stale or missing) while the log claimed the reindex "completed". A rebuild
// that silently covers a prefix is not a rebuild.
async function reindexCollection(collectionName, index, buildRecord, shouldIndex) {
  if (!index) return 0;
  const firestore = admin.firestore();
  let cursor = null;
  let scanned = 0;
  let indexed = 0;
  for (;;) {
    let q = firestore.collection(collectionName).orderBy('__name__').limit(PAGE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;
    scanned += snap.size;
    const records = snap.docs
      .filter((doc) => (shouldIndex ? shouldIndex(doc.data()) : true))
      .map((doc) => buildRecord(doc.id, doc.data()));
    if (records.length) {
      await saveOrDeleteWithRetry(() => index.saveObjects(records));
      indexed += records.length;
    }
    cursor = snap.docs[snap.docs.length - 1];
    if (snap.size < PAGE) break;
  }
  return { scanned, indexed };
}

exports.batchReindex = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async (_context) => {
    if (!client) return;

    log('info', 'Starting scheduled reindex');

    const users = await reindexCollection('users', userIndex, buildUserRecord);
    const posts = await reindexCollection('posts', postIndex, buildPostRecord, isPostIndexable);
    const videos = await reindexCollection('videos', videoIndex, buildVideoRecord, isVideoIndexable);

    log('info', 'Reindex completed', { users, posts, videos });
    return null;
  });

// ----------------------------------------------------------------------
//  5. searchGlobalUsers – authenticated worldwide user discovery callable
// ----------------------------------------------------------------------
function projectPublicUserHit(userId, data = {}, viewerId = null, score = 0) {
  const infoScope = data?.privacy?.profileInfo || data?.profile?.privacy?.profileInfo || 'EVERYONE';
  const infoPublic = userId === viewerId || ['everyone', 'public'].includes(String(infoScope).toLowerCase());
  const creatorScope = data?.privacy?.creatorInfo || data?.profile?.privacy?.creatorInfo || 'EVERYONE';
  const creatorPublic = userId === viewerId || ['everyone', 'public'].includes(String(creatorScope).toLowerCase());
  const locPrivacy = String(data.locationPrivacy || 'public').toLowerCase();
  const hideLoc = locPrivacy === 'hidden' && userId !== viewerId;
  const countryOnlyLoc = locPrivacy === 'country_only' && userId !== viewerId;
  return {
    objectID: userId,
    id: userId,
    uid: userId,
    type: 'user',
    username: data.username || '',
    displayName: data.displayName || data.name || '',
    photoURL: data.photoURL || null,
    followerCount: Number(data.followerCount) || 0,
    followingCount: Number(data.followingCount) || 0,
    isVerified: Boolean(data.isVerified),
    isCreator: Boolean(data.isCreator),
    isPrivate: data.isPrivate === true,
    creatorCategory: creatorPublic ? (data.creatorCategory || null) : null,
    bio: infoPublic ? (data.bio || '') : '',
    location: infoPublic && !hideLoc ? (countryOnlyLoc ? (data.country || '') : (data.location || '')) : '',
    country: infoPublic && !hideLoc ? (data.country || '') : '',
    state: infoPublic && !hideLoc && !countryOnlyLoc ? (data.state || '') : '',
    city: infoPublic && !hideLoc && !countryOnlyLoc ? (data.city || '') : '',
    website: infoPublic ? (data.website || '') : '',
    tagline: infoPublic ? (data.tagline || '') : '',
    profession: infoPublic ? (data.profession || '') : '',
    links: infoPublic && Array.isArray(data.links) ? data.links : [],
    _score: score,
  };
}

function formatPublicLocationFromData(data = {}) {
  const locPrivacy = String(data.locationPrivacy || 'public').toLowerCase();
  if (locPrivacy === 'hidden') return '';
  const raw = typeof data.location === 'string' ? data.location.trim() : '';
  if (locPrivacy === 'country_only') {
    if (data.country) return String(data.country).trim();
    const parts = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    return parts.length > 0 ? parts[parts.length - 1] : '';
  }
  if (raw) return raw;
  return [data.city, data.state, data.country].filter(Boolean).join(', ');
}

function scoreUserMatch(data = {}, cleanQ = '', tokens = [], viewerId = null, userId = null) {
  const infoScope = data?.privacy?.profileInfo || data?.profile?.privacy?.profileInfo || 'EVERYONE';
  const infoPublic = userId === viewerId || infoScope === 'EVERYONE' || infoScope === 'everyone' || infoScope === 'public';
  const creatorScope = data?.privacy?.creatorInfo || data?.profile?.privacy?.creatorInfo || 'EVERYONE';
  const creatorPublic = userId === viewerId || ['everyone', 'public'].includes(String(creatorScope).toLowerCase());
  const uName = String(data.username || '').toLowerCase();
  const dName = String(data.displayName || data.name || '').toLowerCase();
  const category = creatorPublic ? String(data.creatorCategory || '').toLowerCase() : '';
  const extra = infoPublic
    ? `${data.bio || ''} ${data.profession || ''} ${data.location || ''} ${data.country || ''} ${data.state || ''} ${data.city || ''} ${data.firstName || ''} ${data.lastName || ''}`.toLowerCase()
    : '';
  const combined = `${uName} ${dName} ${category} ${extra}`;
  const indexedTokens = Array.isArray(data.searchTokens) ? data.searchTokens : [];

  if (!cleanQ && tokens.length === 0) {
    return 1 + Math.log10((Number(data.followerCount) || 0) + 1) + (data.isVerified ? 1.5 : 0) + (data.isCreator ? 1 : 0);
  }

  let score = 0;
  if (cleanQ) {
    if (uName === cleanQ) score += 30;
    else if (uName.startsWith(cleanQ)) score += 20;
    else if (uName.includes(cleanQ)) score += 10;

    if (dName === cleanQ) score += 24;
    else if (dName.startsWith(cleanQ)) score += 16;
    else if (dName.includes(cleanQ)) score += 9;
  }

  let matchedTokenCount = 0;
  for (const tok of tokens) {
    const cleanTok = tok.replace(/[^a-z0-9]/g, '') || tok;
    if (combined.includes(tok)) {
      matchedTokenCount += 1;
      score += 4;
    } else if (cleanTok && indexedTokens.includes(cleanTok)) {
      matchedTokenCount += 1;
      score += 3.5;
    } else if (
      cleanTok.length >= 2 &&
      indexedTokens.some((st) => typeof st === 'string' && (st === cleanTok || st.startsWith(cleanTok)))
    ) {
      matchedTokenCount += 1;
      score += 2;
    }
  }
  if (tokens.length > 1 && matchedTokenCount === tokens.length) {
    score += 6;
  }
  if (score <= 0) return 0;
  if (data.isVerified) score += 1.5;
  if (data.isCreator) score += 0.75;
  score += Math.min(3, Math.log10((Number(data.followerCount) || 0) + 1) * 0.6);
  return score;
}

exports.searchGlobalUsers = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'searchGlobalUsers', 60, 60000);

  const rawQuery = typeof data?.query === 'string' ? data.query.trim().slice(0, 120) : '';
  const cleanQ = rawQuery.toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ').trim();
  const tokens = cleanQ.split(/\s+/).filter(Boolean).slice(0, 8);
  const limitCount = Math.min(Math.max(Number(data?.limit) || 20, 1), 50);
  const verifiedOnly = Boolean(data?.verifiedOnly);
  const sortBy = typeof data?.sortBy === 'string' ? data.sortBy : 'relevance';
  const scanCursor = typeof data?.scanCursor === 'string' ? data.scanCursor.trim().slice(0, 128) : '';

  const [blockedIds, mutedIds] = await Promise.all([
    readMutualBlockIds(uid),
    readAllEdgeIds('mutes', 'muterId', 'mutedId', uid),
  ]);
  const hiddenIds = new Set([...blockedIds, ...mutedIds]);

  const db = admin.firestore();
  const usersRef = db.collection('users');
  const candidateMap = new Map();
  const rawDocMap = new Map();
  const pendingInfoCandidates = new Map();
  const fetchCap = Math.min(limitCount * 2, 60);

  const addCandidate = (id, docData, explicitScore = null) => {
    if (!id || !docData) return;
    if (hiddenIds.has(id)) return;
    if (docData.isDeleted === true) return;
    const acctStatus = String(docData.accountStatus || 'active').toLowerCase();
    if (acctStatus === 'deleted' || acctStatus === 'banned' || acctStatus === 'suspended') return;
    if (verifiedOnly && docData.isVerified !== true) return;

    const computedScore = explicitScore !== null
      ? explicitScore
      : scoreUserMatch(docData, cleanQ, tokens, uid, id);
    if (tokens.length > 0 && computedScore <= 0) {
      const infoScope = docData?.privacy?.profileInfo || docData?.profile?.privacy?.profileInfo || 'EVERYONE';
      const infoPublic = id === uid || ['everyone', 'public'].includes(String(infoScope).toLowerCase());
      const hasInlineInfo = Boolean(docData.country || docData.state || docData.city || docData.location || docData.bio);
      if (infoPublic && !hasInlineInfo && !pendingInfoCandidates.has(id) && pendingInfoCandidates.size < 100) {
        pendingInfoCandidates.set(id, docData);
      }
      return;
    }

    rawDocMap.set(id, docData);
    const existing = candidateMap.get(id);
    if (!existing || computedScore > existing._score) {
      candidateMap.set(id, projectPublicUserHit(id, docData, uid, computedScore));
    }
  };

  // 1. Query Algolia users index if configured and initial page
  if (userIndex && !scanCursor) {
    try {
      const algoliaRes = await userIndex.search(cleanQ, {
        hitsPerPage: fetchCap,
        ...(verifiedOnly ? { filters: 'isVerified:true' } : {}),
      });
      for (const hit of algoliaRes?.hits || []) {
        const hitId = hit.objectID || hit.id;
        addCandidate(hitId, hit);
      }
    } catch (err) {
      logger.warn('searchGlobalUsers Algolia fallback triggered', { error: err?.message });
    }
  }

  // 2. Indexed Firestore queries (lowercase prefixes, searchTokens, legacy casing) + self doc
  if (!scanCursor) {
    const queryTasks = [];
    if (tokens.length > 0) {
      const firstToken = tokens[0];
      const searchToken = firstToken.replace(/[^a-z0-9]/g, '') || firstToken;
      const secondToken = tokens.length > 1 ? (tokens[1].replace(/[^a-z0-9]/g, '') || tokens[1]) : '';
      if (searchToken.length >= 2) {
        queryTasks.push(usersRef.where('searchTokens', 'array-contains', searchToken).limit(fetchCap).get());
      }
      if (secondToken.length >= 2 && secondToken !== searchToken) {
        queryTasks.push(usersRef.where('searchTokens', 'array-contains', secondToken).limit(fetchCap).get());
      }
      queryTasks.push(
        usersRef.where('usernameLower', '>=', firstToken).where('usernameLower', '<=', `${firstToken}\uf8ff`).orderBy('usernameLower').limit(fetchCap).get(),
        usersRef.where('displayNameLower', '>=', firstToken).where('displayNameLower', '<=', `${firstToken}\uf8ff`).orderBy('displayNameLower').limit(fetchCap).get(),
        usersRef.where('username', '>=', firstToken).where('username', '<=', `${firstToken}\uf8ff`).orderBy('username').limit(fetchCap).get(),
        usersRef.where('displayName', '>=', firstToken).where('displayName', '<=', `${firstToken}\uf8ff`).orderBy('displayName').limit(fetchCap).get(),
      );
      const capFirst = firstToken.charAt(0).toUpperCase() + firstToken.slice(1);
      if (capFirst !== firstToken) {
        queryTasks.push(
          usersRef.where('username', '>=', capFirst).where('username', '<=', `${capFirst}\uf8ff`).orderBy('username').limit(fetchCap).get(),
          usersRef.where('displayName', '>=', capFirst).where('displayName', '<=', `${capFirst}\uf8ff`).orderBy('displayName').limit(fetchCap).get(),
        );
      }
    } else if (sortBy === 'newest') {
      queryTasks.push(usersRef.orderBy('createdAt', 'desc').limit(fetchCap).get());
    } else {
      queryTasks.push(
        usersRef.orderBy('followerCount', 'desc').limit(fetchCap).get(),
        usersRef.orderBy('createdAt', 'desc').limit(fetchCap).get(),
      );
    }

    const [selfRes, ...settled] = await Promise.allSettled([
      usersRef.doc(uid).get(),
      ...queryTasks,
    ]);
    if (selfRes?.status === 'fulfilled' && selfRes.value?.exists) {
      addCandidate(selfRes.value.id, selfRes.value.data());
    }
    for (const outcome of settled) {
      if (outcome.status !== 'fulfilled' || !outcome.value) continue;
      outcome.value.docs.forEach((docSnap) => addCandidate(docSnap.id, docSnap.data()));
    }
  }

  // 3. Global bounded directory sweep for distant/legacy profiles without searchTokens
  let nextScanCursor = null;
  if ((tokens.length > 0 && (scanCursor || candidateMap.size < limitCount)) || (tokens.length === 0 && candidateMap.size < limitCount)) {
    const SCAN_PAGE_SIZE = 200;
    const MAX_SCAN_PAGES = 3;
    let cursorId = scanCursor || null;
    for (let pageIdx = 0; pageIdx < MAX_SCAN_PAGES; pageIdx++) {
      let sweepQuery = usersRef.orderBy(admin.firestore.FieldPath.documentId()).limit(SCAN_PAGE_SIZE);
      if (cursorId) sweepQuery = sweepQuery.startAfter(cursorId);
      const sweepSnap = await sweepQuery.get();
      if (sweepSnap.empty) {
        nextScanCursor = null;
        break;
      }
      sweepSnap.docs.forEach((docSnap) => addCandidate(docSnap.id, docSnap.data()));
      const lastDoc = sweepSnap.docs[sweepSnap.docs.length - 1];
      if (sweepSnap.size < SCAN_PAGE_SIZE) {
        nextScanCursor = null;
        break;
      }
      cursorId = lastDoc.id;
      nextScanCursor = cursorId;
      if (candidateMap.size >= limitCount) break;
    }
  }

  // 3b. Check public profile_info/details for un-indexed location/bio candidates
  // when initial inline scoring found fewer than `limitCount` results.
  if (tokens.length > 0 && candidateMap.size < limitCount && pendingInfoCandidates.size > 0) {
    try {
      const pendingIds = Array.from(pendingInfoCandidates.keys());
      const detailSnaps = [];
      for (let i = 0; i < pendingIds.length; i += 50) {
        const chunkRefs = pendingIds.slice(i, i + 50).map((id) => usersRef.doc(id).collection('profile_info').doc('details'));
        const chunkSnaps = await db.getAll(...chunkRefs);
        detailSnaps.push(...chunkSnaps);
      }
      detailSnaps.forEach((snap, idx) => {
        if (!snap.exists) return;
        const targetId = pendingIds[idx];
        const baseDoc = pendingInfoCandidates.get(targetId) || {};
        const merged = { ...snap.data(), ...baseDoc };
        const publicLoc = formatPublicLocationFromData({ ...snap.data(), locationPrivacy: baseDoc.locationPrivacy });
        const locPrivacy = String(baseDoc.locationPrivacy || 'public').toLowerCase();
        if (locPrivacy === 'hidden' && targetId !== uid) {
          merged.location = '';
          merged.country = '';
          merged.state = '';
          merged.city = '';
        } else if (locPrivacy === 'country_only' && targetId !== uid) {
          merged.location = publicLoc;
          merged.state = '';
          merged.city = '';
        } else if (!merged.location && publicLoc) {
          merged.location = publicLoc;
        }
        const hydratedScore = scoreUserMatch(merged, cleanQ, tokens, uid, targetId);
        if (hydratedScore > 0) {
          addCandidate(targetId, merged, hydratedScore);
        }
      });
    } catch (pendingErr) {
      logger.debug('searchGlobalUsers pending profile_info check skipped', { error: pendingErr?.message });
    }
  }

  const users = Array.from(candidateMap.values());
  if (sortBy === 'followers_desc' || sortBy === 'popular') {
    users.sort((a, b) => (b.followerCount || 0) - (a.followerCount || 0) || b._score - a._score);
  } else {
    users.sort((a, b) => b._score - a._score || (b.followerCount || 0) - (a.followerCount || 0));
  }

  const sliced = users.slice(0, limitCount);
  // Batch-read public profile_info/details for displayed hits missing inline bio/location
  const infoRefs = [];
  const infoTargetIdx = [];
  sliced.forEach((hit, idx) => {
    const rawDoc = rawDocMap.get(hit.id) || {};
    const scope = rawDoc?.privacy?.profileInfo || 'EVERYONE';
    const isPublic = hit.id === uid || scope === 'EVERYONE' || scope === 'everyone' || scope === 'public';
    if (isPublic && !hit.bio && !hit.location) {
      infoRefs.push(usersRef.doc(hit.id).collection('profile_info').doc('details'));
      infoTargetIdx.push(idx);
    }
  });
  if (infoRefs.length > 0) {
    try {
      const infoSnaps = await db.getAll(...infoRefs);
      infoSnaps.forEach((snap, i) => {
        if (!snap.exists) return;
        const details = snap.data() || {};
        const hit = sliced[infoTargetIdx[i]];
        const rawDoc = rawDocMap.get(hit.id) || {};
        if (!hit.bio && details.bio) hit.bio = details.bio;
        if (!hit.profession && details.profession) hit.profession = details.profession;
        const publicLoc = formatPublicLocationFromData({ ...details, locationPrivacy: rawDoc.locationPrivacy });
        if (!hit.location && publicLoc) hit.location = publicLoc;
      });
    } catch (infoErr) {
      logger.debug('searchGlobalUsers profile_info hydration skipped', { error: infoErr?.message });
    }
  }

  const hasMore = Boolean(nextScanCursor) || users.length > limitCount;
  return {
    success: true,
    users: sliced,
    nextCursor: nextScanCursor,
    hasMore,
  };
});
