// functions/feed.js — Arvdoul feed engine
//
// Pull model: O(1) per followed user via batched `in` queries. The following
// feed also works for high-follower accounts without fan-out.
// Sharded rate limiting, cursor recovery, and stale-task cleanup.

const functions = require('firebase-functions');
const { logger } = require('./logger');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

const { assertAdmin } = require('./auth');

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
  const [outgoing, incoming] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', userId).get(),
    db.collection('blocks').where('blockedId', '==', userId).get(),
  ]);
  const ids = new Set();
  outgoing.docs.forEach((d) => ids.add(d.data().blockedId));
  incoming.docs.forEach((d) => ids.add(d.data().blockerId));
  ids.delete(userId);
  return ids;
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
  .onCreate(async (snap, context) => {
    const taskId = context.params.taskId;
    const taskData = snap.data();
    const taskRef = snap.ref;

    // `fanout_tasks` is shared with story fan-out (`stories.js`
    // `processFanoutTask`). Both triggers fire for every created doc; claim only
    // post tasks so the two handlers cannot cancel each other's work (the loser
    // would otherwise find status !== 'pending' and mark the task failed).
    if (!taskData || !taskData.postId) return;

    let shouldProcess = false;
    await db.runTransaction(async (t) => {
      const doc = await t.get(taskRef);
      if (doc.data().status === 'pending') {
        t.update(taskRef, {
          status: 'processing',
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        shouldProcess = true;
      }
    });
    if (!shouldProcess) return;

    const { postId, authorId, snapshot } = taskData;
    if (!postId || !authorId || !snapshot) {
      await taskRef.update({
        status: 'failed',
        error: 'Missing required fields',
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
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
        await taskRef.update({
          status: 'completed',
          fanoutTo: 0,
          message: 'Skipped fan‑out – high follower count (pull model)',
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return;
      }

      const fannedOut = await fanoutPostToFollowersStrict(postId, authorId, snapshot);
      await taskRef.update({
        status: 'completed',
        fanoutTo: fannedOut,
        completedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    } catch (error) {
      await taskRef.update({
        status: 'failed',
        error: error.message.substring(0, 500),
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
  });

// ----------------------------------------------------------------------
// 2. STUCK TASK RECOVERY
// ----------------------------------------------------------------------
exports.recoverStuckFanoutTasks = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async (context) => {
    const stuckTimeout = new Date(Date.now() - STUCK_TASK_TIMEOUT_MS);
    const stuckSnap = await db.collection('fanout_tasks')
      .where('status', '==', 'processing')
      .where('updatedAt', '<', admin.firestore.Timestamp.fromDate(stuckTimeout))
      .limit(20)
      .get();

    if (!stuckSnap.empty) {
      const batch = db.batch();
      stuckSnap.forEach(doc => {
        batch.update(doc.ref, {
          status: 'pending',
          processingError: 'Stuck lock recovered',
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      await commitBatchWithRetry(batch);
    }
    return null;
  });

// ----------------------------------------------------------------------
// 3. CLEANUP & RETRY FAILED TASKS
// ----------------------------------------------------------------------
exports.cleanupAndRetryFanoutTasks = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async (context) => {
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
      const data = taskDoc.data();
      const { postId, authorId, snapshot } = data;
      if (!postId || !authorId || !snapshot) continue;
      await taskDoc.ref.update({
        status: 'processing',
        retries: (data.retries || 0) + 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      try {
        const fannedOut = await fanoutPostToFollowersStrict(postId, authorId, snapshot);
        await taskDoc.ref.update({
          status: 'completed',
          fanoutTo: fannedOut,
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      } catch (error) {
        await taskDoc.ref.update({
          status: 'failed',
          error: error.message.substring(0, 500),
          failedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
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
    const views = stats.views || 0;
    const engagement = likes + comments * 2 + shares * 3 + views * 0.1;
    const createdAt = post.createdAt ? post.createdAt.toDate() : new Date();
    const ageHours = (now - createdAt) / (1000 * 60 * 60);

    const basePersonalization = engagement * Math.exp(-ageHours / 48);
    const baseTrending = engagement * Math.exp(-ageHours / 6);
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
      await db.collection('fanout_tasks').doc(`${postId}_${after.authorId}`).set({
        postId,
        authorId: after.authorId,
        snapshot,
        status: 'pending',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
  });

// ----------------------------------------------------------------------
// 7. GET PERSONALIZED FEED (Callable) – fixed cursors, affinity boost
// ----------------------------------------------------------------------
exports.getPersonalizedFeed = functions.https.onCall(async (data, context) => {
  const startTime = Date.now();
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be logged in.');
  }
  const userId = context.auth.uid;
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

    let userTopics = new Set();
    const recentLikesSnap = await db.collection('user_events')
      .where('userId', '==', userId)
      .where('type', '==', 'like')
      .orderBy('timestamp', 'desc')
      .limit(50)
      .get();
    recentLikesSnap.forEach(doc => {
      (doc.data().topics || []).forEach(t => userTopics.add(t));
    });

    const blockedIds = await resolveHiddenAuthorIds(userId);

    // Friends feed resolves mutual follows (following intersect followers)
    if (feedType === 'friends') {
      const [followingSnap, followersSnap] = await Promise.all([
        db.collection('follows').where('followerId', '==', userId).select('followingId').limit(300).get(),
        db.collection('follows').where('followingId', '==', userId).select('followerId').limit(300).get(),
      ]);
      const followingSet = new Set(followingSnap.docs.map((d) => d.data().followingId));
      const friendIds = followersSnap.docs
        .map((d) => d.data().followerId)
        .filter((fid) => followingSet.has(fid) && !blockedIds.has(fid));

      if (friendIds.length === 0) {
        return { feed: [], hasMore: false, feedType, experimentGroup, generatedAt: new Date().toISOString(), latencyMs: Date.now() - startTime };
      }

      const friendPosts = [];
      for (let i = 0; i < friendIds.length; i += 30) {
        const chunk = friendIds.slice(i, i + 30);
        let fq = db.collection('posts')
          .where('authorId', 'in', chunk)
          .where('status', '==', 'published')
          .where('isDeleted', '==', false);
        if (allowedType) fq = fq.where('type', '==', allowedType);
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
      .where('isDeleted', '==', false);
    if (allowedType) {
      query = query.where('type', '==', allowedType);
    }
    // Chronological, ranked in memory: Firestore excludes documents that lack the
    // sort field, and an ordinary post never stores `personalizationScore`, so
    // ordering on it served only sparks.
    query = query.orderBy('createdAt', 'desc');

    if (lastPostId) {
      const lastDoc = await db.collection('posts').doc(lastPostId).get();
      if (!lastDoc.exists) {
        throw new functions.https.HttpsError('not-found', `Post not found: ${lastPostId}`);
      }
      query = query.startAfter(lastDoc);
    }

    const limit = pageSize + 3;
    const snapshot = await query.limit(limit).get();
    let posts = snapshot.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(p => !blockedIds.has(p.authorId));

    const toMs = (v) => {
      if (!v) return null;
      if (typeof v.toDate === 'function') return v.toDate().getTime();
      if (typeof v.toMillis === 'function') return v.toMillis();
      const parsed = v instanceof Date ? v.getTime() : new Date(v).getTime();
      return Number.isNaN(parsed) ? null : parsed;
    };

    posts = posts.map(p => {
      if (p.personalizationScore == null) {
        const s = p.stats || {};
        const engagement = (s.likes || 0) + (s.comments || 0) * 2 + (s.shares || 0) * 3;
        const createdMs = toMs(p.createdAt);
        const ageHours = createdMs ? Math.max(0, (Date.now() - createdMs) / 3600000) : 0;
        p.personalizationScore = engagement * Math.exp(-ageHours / 48);
      }
      if (userTopics.size > 0 && p.topics) {
        const match = p.topics.some(t => userTopics.has(t));
        if (match) p.personalizationScore *= 1.2;
      }
      return p;
    });

    posts.sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));

    if (experimentGroup === 'exploration_boost') {
      let exploreQ = db.collection('posts')
        .where('status', '==', 'published')
        .where('visibility', '==', 'public')
        .where('isDeleted', '==', false);
      if (allowedType) {
        exploreQ = exploreQ.where('type', '==', allowedType);
      }
      const exploreSnap = await exploreQ
        .orderBy('createdAt', 'desc')
        .limit(5)
        .get();
      let candidates = exploreSnap.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .filter(p => !blockedIds.has(p.authorId) && !posts.some(existing => existing.id === p.id));

      function seededRandom(seed, salt) {
        const str = `${seed}_${salt}`;
        let h = 0;
        for (let i = 0; i < str.length; i++) {
          h = ((h << 5) - h) + str.charCodeAt(i);
          h |= 0;
        }
        return (Math.abs(h) % 1000) / 1000;
      }
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(seededRandom(userId, `${i}`) * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      const injected = candidates.slice(0, 3);
      const seenIds = new Set(posts.map(p => p.id));
      for (const p of injected) {
        if (!seenIds.has(p.id)) {
          posts.push(p);
          seenIds.add(p.id);
        }
      }
    }

    posts.sort((a, b) => b.personalizationScore - a.personalizationScore);
    const hasMore = posts.length > pageSize || snapshot.docs.length === limit;
    const feed = posts.slice(0, pageSize);
    const nextCursor = hasMore && snapshot.docs.length > 0
      ? snapshot.docs[snapshot.docs.length - 1].id
      : null;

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
// and derived from real signals (engagement + recency + topic affinity from
// the caller's own user_events); no synthetic scores are invented.
// ----------------------------------------------------------------------
exports.getPersonalizedFeedML = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be logged in.');
  }
  const userId = context.auth.uid;
  await checkFeedRateLimit(userId);

  const pageSize = Math.min(Math.max(Number(data?.limit) || 20, 1), 50);
  const lastPostId = data?.lastPostId || null;

  try {
    // Topic affinity from the caller's own recent interactions.
    const userTopics = new Set();
    const recentEvents = await db.collection('user_events')
      .where('userId', '==', userId)
      .orderBy('timestamp', 'desc')
      .limit(50)
      .get();
    recentEvents.forEach((doc) => {
      (doc.data().topics || []).forEach((t) => userTopics.add(t));
    });

    const blockedIds = await resolveHiddenAuthorIds(userId);

    // Ordered by createdAt, not personalizationScore: Firestore drops documents
    // that lack the sort field, and an ordinary post never stores
    // `personalizationScore` (only `createSpark` and the scorer cron do), so
    // ordering on it served sparks only and hid every normal post.
    let query = db.collection('posts')
      .where('status', '==', 'published')
      .where('visibility', '==', 'public')
      .where('isDeleted', '==', false)
      .orderBy('createdAt', 'desc');

    if (lastPostId) {
      const lastDoc = await db.collection('posts').doc(lastPostId).get();
      if (!lastDoc.exists) {
        throw new functions.https.HttpsError('not-found', `Post not found: ${lastPostId}`);
      }
      query = query.startAfter(lastDoc);
    }

    const snapshot = await query.limit(pageSize).get();
    const toMs = (v) => {
      if (!v) return null;
      if (typeof v.toDate === 'function') return v.toDate().getTime();
      if (typeof v.toMillis === 'function') return v.toMillis();
      const parsed = v instanceof Date ? v.getTime() : new Date(v).getTime();
      return Number.isNaN(parsed) ? null : parsed;
    };
    const feed = snapshot.docs
      .map((doc) => {
        const p = { id: doc.id, ...doc.data() };
        if (p.personalizationScore == null) {
          // Engagement lives under `stats`; the top-level aliases are never
          // written (same defect class as N433/N444).
          const s = p.stats || {};
          const engagement = (s.likes || 0) + (s.comments || 0) * 2 + (s.shares || 0) * 3;
          const createdMs = toMs(p.createdAt);
          const ageHours = createdMs ? Math.max(0, (Date.now() - createdMs) / 3600000) : 0;
          p.personalizationScore = engagement * Math.exp(-ageHours / 48);
        }
        // Topic affinity boost, only when the caller has a real signal.
        if (userTopics.size > 0 && Array.isArray(p.topics) && p.topics.some((t) => userTopics.has(t))) {
          p.personalizationScore *= 1.2;
        }
        return p;
      })
      .filter((p) => !blockedIds.has(p.authorId));

    // Rank the page in memory (the query is chronological so pagination stays
    // sound) instead of relying on a stored score as the sort key.
    const rankedFeed = [...feed].sort((a, b) => (b.personalizationScore || 0) - (a.personalizationScore || 0));
    const hasMore = snapshot.docs.length === pageSize;
    const nextCursor = hasMore ? snapshot.docs[snapshot.docs.length - 1].id : null;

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

exports.getFollowingFeed = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be logged in.');
  }
  const userId = context.auth.uid;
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
        .where('visibility', '==', 'public')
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
exports.feedHealthCheck = functions.https.onCall(async (data, context) => {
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
