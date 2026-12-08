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
const { log, logger } = require('./logger');
const admin = require('firebase-admin');
const algoliasearch = require('algoliasearch');
const { getRuntimeConfig } = require('./auth');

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
  return Boolean(
    data
    && data.status === 'published'
    && data.visibility === 'public'
    && data.isDeleted !== true
    && data.authorIsPrivate !== true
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
    && data.authorIsPrivate !== true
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
