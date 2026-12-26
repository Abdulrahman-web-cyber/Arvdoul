// functions/feed.js — Arvdoul feed engine
//
// Pull model: O(1) per followed user via batched `in` queries. The following
// feed also works for high-follower accounts without fan-out.
// Sharded rate limiting, cursor recovery, and stale-task cleanup.

const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { logger } = require('./logger');
const admin = require('firebase-admin');
const crypto = require('crypto');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

const { assertAdmin, getUserIdFromContext } = require('./auth');
const { readAllEdgeIds, readMutualBlockIds } = require('./graphHelpers');

// ----------------------------------------------------------------------
// CONSTANTS
// ----------------------------------------------------------------------
const FANOUT_THRESHOLD = parseInt(process.env.FANOUT_THRESHOLD || '10000', 10);
const MAX_BATCH_SIZE = 500;
const SCORE_UPDATE_LIMIT = 1000;
const FEED_RATE_LIMIT = 10;                // per minute
const FEED_RATE_WINDOW_MS = 60_000;
const NUM_RATE_SHARDS = 5;
const STALE_TASK_AGE_MS = 24 * 60 * 60_000;
const FAILED_TASK_MAX_RETRIES = 3;
const FAILED_TASK_RETRY_AGE_MS = 60 * 60_000;
const STUCK_TASK_TIMEOUT_MS = 10 * 60 * 1000;

// ----------------------------------------------------------------------
// UTILITIES
// ----------------------------------------------------------------------
/**
 * Ids of users the viewer must not see content from: those the viewer blocked
 * AND those who blocked the viewer. A block is a mutual denial — reading only
 * the outgoing direction (`blockerId == userId`) lets someone who blocked the
 * viewer keep surfacing their posts into the viewer's feed. Mirrors the client
 * graph spine's both-direction block model (search/stories already read both).
 */
async function resolveHiddenAuthorIds(userId) {
  if (!userId) return new Set();
  // The client feed hides blocked (both directions) AND muted authors. Server
  // feed callables must apply the same set or a muted creator reappears only
  // when the ML/following callable answers.
  const [blocked, muted] = await Promise.all([
    readMutualBlockIds(userId),
    readAllEdgeIds('mutes', 'muterId', 'mutedId', userId),
  ]);
  return new Set([...blocked, ...muted]);
}

async function commitBatchWithRetry(batch, maxRetries = 5) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await batch.commit();
      return;
    } catch (error) {
      if (attempt === maxRetries) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 500));
    }
  }
}

async function runTransactionWithRetry(updateFn, maxRetries = 5) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await db.runTransaction(updateFn);
    } catch (error) {
      if (attempt === maxRetries) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 200));
    }
  }
}

// ----------------------------------------------------------------------
// SHARDED RATE LIMITER
// ----------------------------------------------------------------------
async function checkFeedRateLimit(userId) {
  const now = Date.now();
  const windowStart = now - FEED_RATE_WINDOW_MS;
  const parentRef = db.collection('rate_limits').doc(`${userId}_getFeed`);

  await runTransactionWithRetry(async (t) => {
    const shardRefs = Array.from({ length: NUM_RATE_SHARDS }, (_, i) =>
      parentRef.collection('shards').doc(String(i))
    );
    const shardSnaps = await Promise.all(shardRefs.map(ref => t.get(ref)));
    const shards = shardSnaps.map(snap => snap.exists ? snap.data() : { count: 0, windowStart: 0 });
    const total = shards.reduce((sum, d) => d.windowStart >= windowStart ? sum + d.count : sum, 0);
    if (total >= FEED_RATE_LIMIT) {
      throw new functions.https.HttpsError('resource-exhausted', 'Too many feed requests. Please wait.');
    }
    const shardId = Math.floor(Math.random() * NUM_RATE_SHARDS);
    const shardRef = shardRefs[shardId];
    let data = shards[shardId];
    if (data.windowStart < windowStart) {
      data = { count: 1, windowStart: now, expireAt: new Date(now + FEED_RATE_WINDOW_MS * 2) };
    } else {
      data.count += 1;
    }
    t.set(shardRef, data, { merge: true });
  });
}

// ----------------------------------------------------------------------
// FAN‑OUT (only for low‑follower accounts)
// ----------------------------------------------------------------------
async function fanoutPostToFollowersStrict(postId, authorId, snapshot) {
  const followersRef = db.collection('follows');
  let totalFollowers = 0;
  let lastDoc = null;
  const feedEntry = {
    postId,
    authorId,
    type: snapshot.type || 'post',
    content: snapshot.content || '',
    media: snapshot.media || [],
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    createdAtMs: Date.now(),
  };

  while (true) {
    let query = followersRef
      .where('followingId', '==', authorId)
      .orderBy('__name__')
      .limit(MAX_BATCH_SIZE);
    if (lastDoc) query = query.startAfter(lastDoc);
    const followersSnap = await query.get();
    if (followersSnap.empty) break;

    const followerIds = [];
    followersSnap.forEach(doc => followerIds.push(doc.data().followerId));
    totalFollowers += followerIds.length;

    for (let i = 0; i < followerIds.length; i += MAX_BATCH_SIZE) {
      const chunk = followerIds.slice(i, i + MAX_BATCH_SIZE);
      const batch = db.batch();
      chunk.forEach(fid => {
        const feedDocRef = db.collection('users').doc(fid).collection('feeds').doc(postId);
        batch.set(feedDocRef, feedEntry, { merge: true });
      });
      await commitBatchWithRetry(batch);
    }
    lastDoc = followersSnap.docs[followersSnap.docs.length - 1];
    if (followersSnap.size < MAX_BATCH_SIZE) break;
  }
  return totalFollowers;
}

// ----------------------------------------------------------------------
// 1. FANOUT ON CREATE (atomic)
// ----------------------------------------------------------------------
exports.fanoutPostOnCreate = functions.firestore
  .document('fanout_tasks/{taskId}')
  .onCreate(async (snap) => {
    const taskData = snap.data();
    const taskRef = snap.ref;

    // `fanout_tasks` is shared with story fan-out (`stories.js`
    // `processFanoutTask`). Both triggers fire for every created doc; claim only
    // post tasks so the two handlers cannot cancel each other's work (the loser
    // would otherwise find status !== 'pending' and mark the task failed).
    if (!taskData || !taskData.postId) return;

    const processingToken = crypto.randomUUID();
    let shouldProcess = false;
    await db.runTransaction(async (t) => {
      const doc = await t.get(taskRef);
      if (doc.exists && doc.data()?.status === 'pending') {
        t.update(taskRef, {
          status: 'processing',
          processingToken,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        shouldProcess = true;
      }
    });
    if (!shouldProcess) return;

    // Both the Firebase fast path and the Supabase scheduled consumer use the
    // same fencing token. A stale owner cannot overwrite a newer claim.
    const finishTask = async (patch) => db.runTransaction(async (t) => {
      const current = await t.get(taskRef);
      if (!current.exists || current.data()?.processingToken !== processingToken) return false;
      t.update(taskRef, {
        ...patch,
        processingToken: null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return true;
    });

    const { postId, authorId, snapshot } = taskData;
    if (!postId || !authorId || !snapshot) {
      await finishTask({
        status: 'failed',
        error: 'Missing required fields',
      });
      return;
    }

    try {
      // Read the AUTHORITATIVE follower count: `users/{uid}.followerCount` is
      // seeded 0 at signup and never updated (every follow increments a sharded
      // counter — N431), so trusting the raw field made this threshold never
      // trip and fanned a celebrity's post out to every follower. A count that
      // cannot be resolved is treated as "large" so the pull model is used
      // rather than risking an unbounded write storm.
      let followerCount;
      try {
        const { readUserCounter } = require('./userCounters');
        followerCount = await readUserCounter(authorId, 'followerCount');
      } catch (counterErr) {
        followerCount = Number.MAX_SAFE_INTEGER;
        logger.warn('Fan-out follower-count resolution failed; using pull model', { authorId, error: counterErr.message });
      }

      if (followerCount > FANOUT_THRESHOLD) {
        await finishTask({
          status: 'completed',
          fanoutTo: 0,
          message: 'Skipped fan‑out – high follower count (pull model)',
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return;
      }

      const fannedOut = await fanoutPostToFollowersStrict(postId, authorId, snapshot);
      await finishTask({
        status: 'completed',
        fanoutTo: fannedOut,
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (error) {
      await finishTask({
        status: 'failed',
        retries: Number(taskData.retries || 0) + 1,
        error: error.message.substring(0, 500),
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
  });

// ----------------------------------------------------------------------
// 2. STUCK TASK RECOVERY
// ----------------------------------------------------------------------
exports.recoverStuckFanoutTasks = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async (_context) => {
    const stuckTimeout = new Date(Date.now() - STUCK_TASK_TIMEOUT_MS);
    const stuckSnap = await db.collection('fanout_tasks')
      .where('status', '==', 'processing')
      .where('updatedAt', '<', admin.firestore.Timestamp.fromDate(stuckTimeout))
      .limit(20)
      .get();

    for (const doc of stuckSnap.docs) {
      await db.runTransaction(async (t) => {
        const fresh = await t.get(doc.ref);
        const data = fresh.data() || {};
        const updatedAt = data.updatedAt?.toDate?.() || (data.updatedAt ? new Date(data.updatedAt) : null);
        if (
          !fresh.exists ||
          data.status !== 'processing' ||
          !updatedAt ||
          updatedAt.getTime() >= stuckTimeout.getTime()
        ) return;
        const retries = Number(data.retries || 0) + 1;
        t.update(doc.ref, {
          status: retries >= FAILED_TASK_MAX_RETRIES ? 'failed' : 'pending',
          retries,
          processingToken: null,
          processingError: 'Stuck lock recovered',
          ...(retries >= FAILED_TASK_MAX_RETRIES ? { error: 'Fan-out exceeded the maximum number of stuck-lease recoveries' } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
    }
    return null;
  });

// ----------------------------------------------------------------------
// 3. CLEANUP & RETRY FAILED TASKS
// ----------------------------------------------------------------------
exports.cleanupAndRetryFanoutTasks = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async (_context) => {
    const cutoff = new Date(Date.now() - STALE_TASK_AGE_MS);
    // Drain the whole stale backlog in bounded pages (the old version read every
    // completed/failed task into one batch, which throws >500 ops and then
    // silently never cleaned the rest).
    for (;;) {
      const staleSnap = await db.collection('fanout_tasks')
        .where('status', 'in', ['completed', 'failed'])
        .where('createdAt', '<', admin.firestore.Timestamp.fromDate(cutoff))
        .limit(400)
        .get();
      if (staleSnap.empty) break;
      const batch = db.batch();
      staleSnap.forEach(doc => batch.delete(doc.ref));
      await commitBatchWithRetry(batch);
      if (staleSnap.size < 400) break;
    }

    const retryCutoff = new Date(Date.now() - FAILED_TASK_RETRY_AGE_MS);
    const failedSnap = await db.collection('fanout_tasks')
      .where('status', '==', 'failed')
      .where('createdAt', '>=', admin.firestore.Timestamp.fromDate(retryCutoff))
      .where('retries', '<', FAILED_TASK_MAX_RETRIES)
      .limit(10)
      .get();

    for (const taskDoc of failedSnap.docs) {
      const processingToken = crypto.randomUUID();
      const claimed = await db.runTransaction(async (t) => {
        const fresh = await t.get(taskDoc.ref);
        const data = fresh.data() || {};
        if (
          !fresh.exists ||
          data.status !== 'failed' ||
          data.storyId ||
          !data.postId ||
          !data.authorId ||
          !data.snapshot ||
          Number(data.retries || 0) >= FAILED_TASK_MAX_RETRIES
        ) return null;
        const retries = Number(data.retries || 0) + 1;
        t.update(taskDoc.ref, {
          status: 'processing',
          processingToken,
          retries,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { ...data, retries };
      });
      if (!claimed) continue;

      const finishRetry = async (patch) => db.runTransaction(async (t) => {
        const fresh = await t.get(taskDoc.ref);
        if (!fresh.exists || fresh.data()?.processingToken !== processingToken) return false;
        t.update(taskDoc.ref, {
          ...patch,
          processingToken: null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return true;
      });

      try {
        const fannedOut = await fanoutPostToFollowersStrict(claimed.postId, claimed.authorId, claimed.snapshot);
        await finishRetry({
          status: 'completed',
          fanoutTo: fannedOut,
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
          error: null,
        });
      } catch (error) {
        await finishRetry({
          status: 'failed',
          error: error.message.substring(0, 500),
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }
    return null;
  });

// ----------------------------------------------------------------------
// 4. SCORE UPDATE (deterministic)
// ----------------------------------------------------------------------
function deterministicRandom(postId, seed = '') {
  let hash = 0;
  const str = `${postId}_${seed}`;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return (Math.abs(hash) % 1000) / 1000;
}

async function processScoreUpdates(trendingOnly = false) {
  const now = new Date();
  const cursorDocRef = db.collection('system').doc('score_update_cursor');
  const cursorSnap = await cursorDocRef.get();
  let lastScoreUpdatedAt = null;
  let lastDocId = null;

  if (cursorSnap.exists) {
    lastScoreUpdatedAt = cursorSnap.data().lastScoreUpdatedAt;
    lastDocId = cursorSnap.data().lastDocId;
  }

  const fallbackCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000);

  let postsQuery = db.collection('posts')
    .where('status', '==', 'published')
    .where('visibility', '==', 'public')
    .where('isDeleted', '==', false)
    .orderBy('scoreUpdatedAt', 'asc')
    .orderBy('__name__', 'asc')
    .limit(SCORE_UPDATE_LIMIT);

  if (lastScoreUpdatedAt && lastDocId) {
    postsQuery = postsQuery.startAfter(lastScoreUpdatedAt, lastDocId);
  } else {
    postsQuery = postsQuery.startAt(admin.firestore.Timestamp.fromDate(fallbackCutoff));
  }

  const postsSnap = await postsQuery.get();
  if (postsSnap.empty) return { processed: 0 };

  let batch = db.batch();
  let ops = 0;
  const lastDoc = postsSnap.docs[postsSnap.docs.length - 1];

  for (const doc of postsSnap.docs) {
    const post = doc.data();
    const postId = doc.id;
    // Engagement lives under `stats` (written by firestoreService and mirrored
    // from the sharded counters by `aggregatePostCounters`). The previous
    // top-level `likeCount`/`commentCount`/`shareCount`/`viewCount` reads are
    // never written anywhere, so the engagement term was a constant 0 and every
    // post ranked purely by recency (N433).
    const stats = post.stats || {};
    const likes = stats.likes || 0;
    const comments = stats.comments || 0;
    const shares = stats.shares || 0;
    const saves = stats.saves || 0;
    const gifts = stats.gifts || 0;
    const views = stats.views || 0;
    const engagement = likes + comments * 2 + shares * 3 + saves * 3 + gifts * 4 + views * 0.1;
    const createdAt = post.createdAt ? post.createdAt.toDate() : new Date();
    const ageHours = Math.max(0, (now - createdAt) / (1000 * 60 * 60));
    const velocityBoost = ageHours < 6 && engagement >= 5 ? 1.25 : 1;

    const basePersonalization = engagement * velocityBoost * Math.exp(-ageHours / 48);
    const baseTrending = engagement * velocityBoost * Math.exp(-ageHours / 6);
    const persRandomFactor = 0.98 + deterministicRandom(postId, 'pers') * 0.04;
    const trendRandomFactor = 0.98 + deterministicRandom(postId, 'trend') * 0.04;

    const updates = {
      trendingScore: +(baseTrending * trendRandomFactor).toFixed(6),
      scoreUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (!trendingOnly) {
      updates.personalizationScore = +(basePersonalization * persRandomFactor).toFixed(6);
    }

    batch.update(doc.ref, updates);
    ops++;
    if (ops >= 500) {
      await commitBatchWithRetry(batch);
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await commitBatchWithRetry(batch);

  const lastData = lastDoc.data();
  await cursorDocRef.set({
    lastScoreUpdatedAt: lastData.scoreUpdatedAt || lastData.updatedAt,
    lastDocId: lastDoc.id,
  }, { merge: true });

  return { processed: postsSnap.size };
}

// ----------------------------------------------------------------------
// 5. SCHEDULED SCORE UPDATES
// ----------------------------------------------------------------------
exports.updatePersonalizationScores = functions.pubsub
  .schedule('every 30 minutes')
  .onRun(async () => processScoreUpdates(false));

exports.updateTrendingScores = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async () => processScoreUpdates(true));

// ----------------------------------------------------------------------
// 6. FEED INVALIDATION ON POST UPDATE
// ----------------------------------------------------------------------
async function removePostFromAllFeedsPaginated(postId) {
  const pageSize = 500;
  const feedGroup = db.collectionGroup('feeds');
  let lastDoc = null;
  while (true) {
    let query = feedGroup
      .where('postId', '==', postId)
      .orderBy('__name__', 'asc')
      .limit(pageSize);
    if (lastDoc) query = query.startAfter(lastDoc);
    const snap = await query.get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.forEach(doc => batch.delete(doc.ref));
    await commitBatchWithRetry(batch);
    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < pageSize) break;
  }
}

exports.feedInvalidationOnPostUpdate = functions.firestore
  .document('posts/{postId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    const postId = context.params.postId;

    const wasVisible = before.status === 'published' && before.visibility === 'public' && !before.isDeleted;
    const isVisible = after.status === 'published' && after.visibility === 'public' && !after.isDeleted;

    if (wasVisible && !isVisible) {
      await removePostFromAllFeedsPaginated(postId);
    }
    if (!wasVisible && isVisible) {
      const snapshot = {
        type: after.type,
        content: after.content,
        media: after.media,
        createdAt: after.createdAt,
      };
      const taskRef = db.collection('fanout_tasks').doc(`${postId}_${after.authorId}`);
      await db.runTransaction(async (t) => {
        const existing = await t.get(taskRef);
        if (existing.exists) return;
        t.create(taskRef, {
          postId,
          authorId: after.authorId,
          snapshot,
          status: 'pending',
          retries: 0,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
    }
  });

// ----------------------------------------------------------------------
// 7. GET PERSONALIZED FEED (Callable) – fixed cursors, affinity boost
// ----------------------------------------------------------------------
exports.getPersonalizedFeed = functions.https.onCall(callableOptions(), async (data, context) => {
  const startTime = Date.now();
  const userId = getUserIdFromContext(context);
  await checkFeedRateLimit(userId);

  const { feedType = 'for_you', pageSize = 20, lastPostId, type = null } = data || {};
  const allowedType = typeof type === 'string' && ['video', 'post', 'image', 'poll', 'question', 'link'].includes(type) ? type : null;

  try {
    let experimentGroup = 'control';
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
      hash = ((hash << 5) - hash) + userId.charCodeAt(i);
      hash |= 0;
    }
    experimentGroup = Math.abs(hash) % 3 === 0 ? 'weight_tuning' : 'exploration_boost';

    const [userSnap, followingSnap, eventsSnap] = await Promise.all([
      db.collection('users').doc(userId).get().catch(() => null),
      db.collection('follows').where('followerId', '==', userId).select('followingId').limit(150).get().catch(() => ({ docs: [] })),
      db.collection('user_events')
        .where('userId', '==', userId)
        .orderBy('timestamp', 'desc')
        .limit(60)
        .get()
        .catch(() => ({ forEach: () => {} })),
    ]);

    const topicWeights = new Map();
    const authorAffinity = new Map();
    const preferredTypes = new Map();
    const followingSet = new Set((followingSnap?.docs || []).map((d) => d.data()?.followingId).filter(Boolean));
    followingSet.forEach((aid) => authorAffinity.set(aid, 1.35));

    if (userSnap?.exists) {
      const uData = userSnap.data() || {};
      const declared = [
        ...(Array.isArray(uData.interests) ? uData.interests : []),
        ...(Array.isArray(uData.favoriteTopics) ? uData.favoriteTopics : []),
      ];
      declared.forEach((raw) => {
        const key = String(raw || '').trim().toLowerCase();
        if (key) topicWeights.set(key, (topicWeights.get(key) || 0) + 1.5);
      });
    }

    const eventTypeWeight = { share: 2.5, save: 2.2, comment: 2.0, like: 1.5, view: 0.6 };
    eventsSnap.forEach((doc) => {
      const ev = doc.data() || {};
      const w = eventTypeWeight[ev.type] || 1.0;
      (Array.isArray(ev.topics) ? ev.topics : []).forEach((raw) => {
        const key = String(raw || '').trim().toLowerCase();
        if (key) topicWeights.set(key, (topicWeights.get(key) || 0) + w);
      });
      if (ev.authorId) {
        authorAffinity.set(ev.authorId, Math.min(1.65, (authorAffinity.get(ev.authorId) || 1.0) + w * 0.08));
      }
      if (ev.postType || ev.contentType) {
        const pt = String(ev.postType || ev.contentType).toLowerCase();
        preferredTypes.set(pt, (preferredTypes.get(pt) || 0) + w);
      }
    });

    const blockedIds = await resolveHiddenAuthorIds(userId);

    // Friends feed resolves mutual follows (following intersect followers)
    if (feedType === 'friends') {
      const followersSnap = await db.collection('follows')
        .where('followingId', '==', userId)
        .select('followerId')
        .limit(300)
        .get();
      const friendIds = followersSnap.docs
        .map((d) => d.data().followerId)
        .filter((fid) => followingSet.has(fid) && !blockedIds.has(fid));

      if (friendIds.length === 0) {
        return { feed: [], hasMore: false, feedType, experimentGroup, generatedAt: new Date().toISOString(), latencyMs: Date.now() - startTime };
      }

      let friendsCursorDate = null;
      if (lastPostId) {
        const cursorSnap = await db.collection('posts').doc(lastPostId).get();
        if (!cursorSnap.exists) {
          throw new functions.https.HttpsError('not-found', `Post not found: ${lastPostId}`);
        }
        const cursorCreated = cursorSnap.data()?.createdAt;
        friendsCursorDate = typeof cursorCreated?.toDate === 'function' ? cursorCreated.toDate() : cursorCreated;
        if (!friendsCursorDate) {
          throw new functions.https.HttpsError('failed-precondition', 'The feed cursor has no timestamp');
        }
      }

      const friendPosts = [];
      for (let i = 0; i < friendIds.length; i += 30) {
        const chunk = friendIds.slice(i, i + 30);
        let fq = db.collection('posts')
          .where('authorId', 'in', chunk)
          .where('status', '==', 'published')
          .where('isDeleted', '==', false);
        if (allowedType) fq = fq.where('type', '==', allowedType);
        // Page the friends feed on the same timestamp cursor the client sends;
        // ignoring it returned page 1 forever on "load more".
        if (friendsCursorDate) fq = fq.where('createdAt', '<', friendsCursorDate);
        fq = fq.orderBy('createdAt', 'desc').limit(15);
        const fSnap = await fq.get();
        fSnap.forEach((doc) => {
          const d = doc.data();
          if (['public', 'followers', 'friends', 'connections'].includes(d.visibility || 'public')) {
            friendPosts.push({ id: doc.id, ...d });
          }
        });
      }
      friendPosts.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
      const feed = friendPosts.slice(0, pageSize);
      return {
        feed,
        hasMore: friendPosts.length > pageSize,
        feedType,
        experimentGroup,
        generatedAt: new Date().toISOString(),
        latencyMs: Date.now() - startTime,
      };
    }

    let query = db.collection('posts')
      .where('status', '==', 'published')
      .where('visibility', '==', 'public')
      // A public post from a private account is readable only by its approved
      // followers; a global discovery query must not serve it to strangers.
      .where('authorIsPrivate', '==', false)
      .where('isDeleted', '==', false);
    if (allowedType) {
      query = query.where('type', '==', allowedType);
    }
    query = query.orderBy('createdAt', 'desc');

    if (lastPostId) {
      const lastDoc = await db.collection('posts').doc(lastPostId).get();
      if (!lastDoc.exists) {
        throw new functions.https.HttpsError('not-found', `Post not found: ${lastPostId}`);
      }
      query = query.startAfter(lastDoc);
    }

    const candidateLimit = Math.min(60, Math.max(pageSize * 3, 30));
    const snapshot = await query.limit(candidateLimit).get();
    const visibleDocs = [];
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (!blockedIds.has(data.authorId)) {
        visibleDocs.push(doc);
      }
    }
    const pageRawDocs = visibleDocs.slice(0, pageSize);
    const hasExtraVisible = visibleDocs.length > pageSize;
    let posts = pageRawDocs.map((doc) => ({ id: doc.id, ...doc.data() }));

    const toMs = (v) => {
      if (!v) return null;
      if (typeof v.toDate === 'function') return v.toDate().getTime();
      if (typeof v.toMillis === 'function') return v.toMillis();
      const parsed = v instanceof Date ? v.getTime() : new Date(v).getTime();
      return Number.isNaN(parsed) ? null : parsed;
    };

    const scorePost = (p) => {
      const s = p.stats || {};
      const engagement = (s.likes || 0)
        + (s.comments || 0) * 2
        + (s.shares || 0) * 3
        + (s.saves || 0) * 2.5
        + Math.log1p(Math.max(0, s.views || 0)) * 0.5
        + 1;
      const createdMs = toMs(p.createdAt);
      const ageHours = createdMs ? Math.max(0, (Date.now() - createdMs) / 3600000) : 0;
      const velocity = engagement / Math.pow(ageHours + 2, 1.25);

      const postTopics = [
        ...(Array.isArray(p.topics) ? p.topics : []),
        ...(Array.isArray(p.hashtags) ? p.hashtags : []),
      ].map((t) => String(t || '').replace(/^#/, '').trim().toLowerCase()).filter(Boolean);

      let topicMultiplier = 1.0;
      if (topicWeights.size > 0 && postTopics.length > 0) {
        let matchScore = 0;
        postTopics.forEach((t) => { matchScore += topicWeights.get(t) || 0; });
        if (matchScore > 0) {
          topicMultiplier = 1 + Math.min(0.65, matchScore * 0.12);
        }
      }

      const authorMult = authorAffinity.get(p.authorId) || 1.0;
      const postTypeKey = String(p.type || '').toLowerCase();
      const typeBoost = preferredTypes.has(postTypeKey)
        ? 1 + Math.min(0.25, (preferredTypes.get(postTypeKey) || 0) * 0.04)
        : 1.0;

      const base = (typeof p.personalizationScore === 'number' && p.personalizationScore > 0)
        ? (p.personalizationScore * 0.4 + velocity * 0.6)
        : velocity;
      return base * topicMultiplier * authorMult * typeBoost;
    };

    posts = posts.map((p) => ({ ...p, personalizationScore: scorePost(p) }));
    posts.sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));

    // Apply soft author-repetition penalty so one creator never dominates a page
    const authorSeen = new Map();
    posts = posts.map((p) => {
      const count = authorSeen.get(p.authorId) || 0;
      authorSeen.set(p.authorId, count + 1);
      if (count === 0) return p;
      return { ...p, personalizationScore: p.personalizationScore * Math.pow(0.65, count) };
    });

    if (experimentGroup === 'exploration_boost' && posts.length > 3) {
      function seededRandom(seed, salt) {
        const str = `${seed}_${salt}`;
        let h = 0;
        for (let i = 0; i < str.length; i++) {
          h = ((h << 5) - h) + str.charCodeAt(i);
          h |= 0;
        }
        return (Math.abs(h) % 1000) / 1000;
      }
      const tailPool = posts.slice(Math.min(pageSize, posts.length));
      if (tailPool.length > 0) {
        const idx = Math.floor(seededRandom(userId, String(posts.length)) * tailPool.length);
        const exploreCandidate = tailPool[idx];
        if (exploreCandidate) {
          exploreCandidate.personalizationScore *= 1.18;
        }
      }
    }

    posts.sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));
    const feed = posts.slice(0, pageSize);
    const lastConsumedDoc = pageRawDocs.length > 0
      ? pageRawDocs[pageRawDocs.length - 1]
      : (snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null);
    const hasMore = (hasExtraVisible || snapshot.docs.length === candidateLimit) && Boolean(lastConsumedDoc);
    const nextCursor = hasMore ? lastConsumedDoc.id : null;

    return {
      feed,
      hasMore,
      nextCursor,
      feedType,
      experimentGroup,
      generatedAt: new Date().toISOString(),
      latencyMs: Date.now() - startTime,
    };
  } catch (error) {
    logger.error('getPersonalizedFeed failed', { error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ----------------------------------------------------------------------
// 8. GET ML-PERSONALIZED FEED (Callable) – paginated, ML experiment group
//
// The client (feedService._getMLPersonalizedFeed) asks for this endpoint when
// it selects the `ml_personalized` experiment arm. It returns the paginated
// shape that service expects: { feed, nextCursor }. Scoring is deterministic
// and derived from real signals (engagement + recency + topic/author affinity
// from the caller's own user_events, profile interests, and follows).
// ----------------------------------------------------------------------
exports.getPersonalizedFeedML = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  await checkFeedRateLimit(userId);

  const pageSize = Math.min(Math.max(Number(data?.limit) || 20, 1), 50);
  const lastPostId = data?.lastPostId || null;

  try {
    const [userSnap, followingSnap, recentEvents] = await Promise.all([
      db.collection('users').doc(userId).get().catch(() => null),
      db.collection('follows').where('followerId', '==', userId).select('followingId').limit(150).get().catch(() => ({ docs: [] })),
      db.collection('user_events')
        .where('userId', '==', userId)
        .orderBy('timestamp', 'desc')
        .limit(60)
        .get()
        .catch(() => ({ forEach: () => {} })),
    ]);

    const topicWeights = new Map();
    const authorAffinity = new Map();
    (followingSnap?.docs || []).forEach((d) => {
      const aid = d.data()?.followingId;
      if (aid) authorAffinity.set(aid, 1.35);
    });
    if (userSnap?.exists) {
      const uData = userSnap.data() || {};
      [
        ...(Array.isArray(uData.interests) ? uData.interests : []),
        ...(Array.isArray(uData.favoriteTopics) ? uData.favoriteTopics : []),
      ].forEach((raw) => {
        const key = String(raw || '').trim().toLowerCase();
        if (key) topicWeights.set(key, (topicWeights.get(key) || 0) + 1.5);
      });
    }
    const eventTypeWeight = { share: 2.5, save: 2.2, comment: 2.0, like: 1.5, view: 0.6 };
    recentEvents.forEach((doc) => {
      const ev = doc.data() || {};
      const w = eventTypeWeight[ev.type] || 1.0;
      (Array.isArray(ev.topics) ? ev.topics : []).forEach((t) => {
        const key = String(t || '').trim().toLowerCase();
        if (key) topicWeights.set(key, (topicWeights.get(key) || 0) + w);
      });
      if (ev.authorId) {
        authorAffinity.set(ev.authorId, Math.min(1.65, (authorAffinity.get(ev.authorId) || 1.0) + w * 0.08));
      }
    });

    const blockedIds = await resolveHiddenAuthorIds(userId);

    let query = db.collection('posts')
      .where('status', '==', 'published')
      .where('visibility', '==', 'public')
      .where('authorIsPrivate', '==', false)
      .where('isDeleted', '==', false)
      .orderBy('createdAt', 'desc');

    if (lastPostId) {
      const lastDoc = await db.collection('posts').doc(lastPostId).get();
      if (!lastDoc.exists) {
        throw new functions.https.HttpsError('not-found', `Post not found: ${lastPostId}`);
      }
      query = query.startAfter(lastDoc);
    }

    const candidateLimit = Math.min(60, pageSize * 2);
    const snapshot = await query.limit(candidateLimit).get();
    const visibleDocs = [];
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (!blockedIds.has(data.authorId)) {
        visibleDocs.push(doc);
      }
    }
    const pageRawDocs = visibleDocs.slice(0, pageSize);
    const hasExtraVisible = visibleDocs.length > pageSize;
    const toMs = (v) => {
      if (!v) return null;
      if (typeof v.toDate === 'function') return v.toDate().getTime();
      if (typeof v.toMillis === 'function') return v.toMillis();
      const parsed = v instanceof Date ? v.getTime() : new Date(v).getTime();
      return Number.isNaN(parsed) ? null : parsed;
    };
    const scored = pageRawDocs.map((doc) => {
      const p = { id: doc.id, ...doc.data() };
      const s = p.stats || {};
      const engagement = (s.likes || 0)
        + (s.comments || 0) * 2
        + (s.shares || 0) * 3
        + (s.saves || 0) * 2.5
        + Math.log1p(Math.max(0, s.views || 0)) * 0.5
        + 1;
      const createdMs = toMs(p.createdAt);
      const ageHours = createdMs ? Math.max(0, (Date.now() - createdMs) / 3600000) : 0;
      const velocity = engagement / Math.pow(ageHours + 2, 1.25);

      let score = (typeof p.personalizationScore === 'number' && p.personalizationScore > 0)
        ? (p.personalizationScore * 0.4 + velocity * 0.6)
        : velocity;

      const postTopics = [
        ...(Array.isArray(p.topics) ? p.topics : []),
        ...(Array.isArray(p.hashtags) ? p.hashtags : []),
      ].map((t) => String(t || '').replace(/^#/, '').trim().toLowerCase()).filter(Boolean);
      if (topicWeights.size > 0 && postTopics.length > 0) {
        let matchScore = 0;
        postTopics.forEach((t) => { matchScore += topicWeights.get(t) || 0; });
        if (matchScore > 0) score *= 1 + Math.min(0.65, matchScore * 0.12);
      }
      score *= authorAffinity.get(p.authorId) || 1.0;
      p.personalizationScore = score;
      return p;
    });

    scored.sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));
    const authorSeen = new Map();
    const diversified = scored.map((p) => {
      const count = authorSeen.get(p.authorId) || 0;
      authorSeen.set(p.authorId, count + 1);
      if (count === 0) return p;
      return { ...p, personalizationScore: p.personalizationScore * Math.pow(0.65, count) };
    });
    diversified.sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));

    const lastConsumedDoc = pageRawDocs.length > 0
      ? pageRawDocs[pageRawDocs.length - 1]
      : (snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null);
    const hasMore = (hasExtraVisible || snapshot.docs.length === candidateLimit) && Boolean(lastConsumedDoc);
    const rankedFeed = diversified.slice(0, pageSize);
    const nextCursor = hasMore ? lastConsumedDoc.id : null;

    return { feed: rankedFeed, nextCursor, hasMore, personalized: true, generatedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    logger.error('getPersonalizedFeedML failed', { error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ----------------------------------------------------------------------
// 9. GET FOLLOWING FEED (Callable) – FIXED: batched IN queries, O(1) reads
// ----------------------------------------------------------------------
// A following-feed request reads at most this many follow edges (10 batches of
// 30 `in` queries). Beyond it the newest follows win.
const FOLLOWING_FEED_MAX_FOLLOWS = 300;

exports.getFollowingFeed = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  await checkFeedRateLimit(userId);

  const { pageSize = 20, lastCreatedAt, lastPostId = null } = data;

  try {
    // 1. Get list of followed users
    // Bounded: this callable used to read *every* follow edge and then run one
    // posts query per 30 followed accounts, so a user following 3,000 accounts
    // issued 100+ queries per feed load. Newest follows first keeps the most
    // relevant authors when the set is larger than the cap.
    const followsSnap = await db.collection('follows')
      .where('followerId', '==', userId)
      .orderBy('createdAt', 'desc')
      .select('followingId')
      .limit(FOLLOWING_FEED_MAX_FOLLOWS)
      .get();
    const followedIds = followsSnap.docs.map(doc => doc.data().followingId).filter(Boolean);
    if (followedIds.length === 0) return { feed: [], hasMore: false };

    // 2. Blocked users filter (both directions)
    const blockedIds = await resolveHiddenAuthorIds(userId);

    // 3. Fetch posts from followed users using batched IN queries (max 30 per batch)
    const lastDate = lastCreatedAt ? new Date(lastCreatedAt) : null;
    const validCursorDate = lastDate && !Number.isNaN(lastDate.getTime()) ? lastDate : null;
    const posts = [];
    const seenIds = new Set();
    const chunkSize = 30;
    const perChunkLimit = Math.max(10, Math.min(30, Math.ceil((pageSize * 2) / Math.max(1, Math.ceil(followedIds.length / chunkSize)))));
    for (let i = 0; i < followedIds.length; i += chunkSize) {
      const chunk = followedIds.slice(i, i + chunkSize);
      let postsQuery = db.collection('posts')
        .where('authorId', 'in', chunk)
        .where('status', '==', 'published')
        .where('isDeleted', '==', false);
      if (validCursorDate) {
        postsQuery = postsQuery.where('createdAt', '<=', validCursorDate);
      }
      postsQuery = postsQuery
        .orderBy('createdAt', 'desc')
        .limit(perChunkLimit);

      const snapshot = await postsQuery.get();
      snapshot.forEach(doc => {
        if (seenIds.has(doc.id)) return;
        const d = doc.data();
        const visibility = d.visibility || 'public';
        // A follow edge is the viewer's consent to see this author's public
        // and followers-only posts, including when the author is private.
        // Friends/connections still require the reverse edge and are served by
        // the friends feed.
        if (visibility !== 'public' && visibility !== 'followers') return;
        if (!blockedIds.has(d.authorId)) {
          seenIds.add(doc.id);
          posts.push({
            id: doc.id,
            ...d,
            createdAt: d.createdAt?.toDate?.() || new Date(),
          });
        }
      });
    }

    // 4. Sort globally by createdAt desc (+ id tie-breaker), strictly exclude cursor boundary
    posts.sort((a, b) => (b.createdAt - a.createdAt) || String(a.id).localeCompare(String(b.id)));
    const filtered = validCursorDate
      ? posts.filter((p) => {
          const ms = p.createdAt.getTime();
          const cMs = validCursorDate.getTime();
          if (ms < cMs) return true;
          if (ms === cMs && lastPostId && p.id > lastPostId) return true;
          return false;
        })
      : posts;
    const paginated = filtered.slice(0, pageSize);
    const hasMore = filtered.length > pageSize;
    const lastItem = paginated.length > 0 ? paginated[paginated.length - 1] : null;
    const nextCursor = lastItem ? lastItem.createdAt.toISOString() : null;
    const nextCursorPostId = lastItem ? lastItem.id : null;

    return {
      feed: paginated,
      hasMore,
      nextCursor,
      nextCursorPostId,
      feedType: 'following',
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    logger.error('getFollowingFeed failed', { error: error.message });
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ----------------------------------------------------------------------
// 9. FEED HEALTH CHECK
// ----------------------------------------------------------------------
exports.feedHealthCheck = functions.https.onCall(callableOptions(), async (data, context) => {
  // Operational telemetry over server-only `fanout_tasks`: admin-only. It was
  // callable by anyone (signed in or not) and leaked queue health.
  await assertAdmin(context);
  try {
    const [pendingCount, failedCount, processingCount] = await Promise.all([
      db.collection('fanout_tasks').where('status', '==', 'processing').count().get().then(c => c.data().count),
      db.collection('fanout_tasks').where('status', '==', 'failed').count().get().then(c => c.data().count),
      db.collection('fanout_tasks').where('status', '==', 'pending').count().get().then(c => c.data().count),
    ]);
    return {
      status: 'healthy',
      pendingFanoutTasks: pendingCount,
      failedFanoutTasks: failedCount,
      processingFanoutTasks: processingCount,
      timestamp: new Date().toISOString(),
    };
  } catch (error) {
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ==================== REQUIRED FIRESTORE INDEXES ====================
/*
  1. posts: status ASC, visibility ASC, isDeleted ASC, personalizationScore DESC, createdAt DESC
  2. posts: status ASC, visibility ASC, isDeleted ASC, createdAt DESC
  3. posts: status ASC, visibility ASC, isDeleted ASC, scoreUpdatedAt ASC, __name__ ASC
  4. follows: followingId ASC, __name__ ASC
  5. blocks: blockerId ASC, blockedId ASC
  6. user_events: userId ASC, type ASC, timestamp DESC
  7. Collection group "feeds": postId ASC, __name__ ASC (for invalidation)
  8. fanout_tasks: status ASC, createdAt ASC (for cleanup)
  9. fanout_tasks: status ASC, updatedAt ASC (for stuck recovery)
*/

// Roadmap: ML-ranked feed. Replace the chronological query with ranking that
// uses user embeddings, watch-time weights, and diversity filtering. Tracked
// work, not shipped behavior.
