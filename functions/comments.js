// functions/comments.js — comment moderation and mentions
//
// Perspective API moderation, re-moderation, batched mentions, Cloud Tasks
// push. Per-user rate limiting, idempotent moderation, a strict 5-mention
// limit, cursor-safe cleanup, and structured logging.
//
// Required configuration:
//   firebase functions:config:set perspective.api_key="YOUR_KEY"
// Required Firestore composite indexes are documented at the bottom of this file.

const functions = require('firebase-functions');
const { log } = require('./logger');
const admin = require('firebase-admin');
const { enqueuePush } = require('./pushQueue');
const { checkRateLimit } = require('./rateLimit');
const { isFlagEnabled } = require('./featureFlags');
const { getRuntimeConfig } = require('./auth');

// A single shared Admin SDK instance. This module previously referenced a bare
// `db` that was never defined (no `admin.initializeApp()` either), so every
// moderation and mention-resolution path threw `ReferenceError: db is not
// defined` at runtime — invisible to the deploy test, which only loads modules.
if (!admin.apps.length) {
  admin.initializeApp();
}
const db = admin.firestore();
// `FieldValue.serverTimestamp()` is used throughout the moderation/mention
// writes below; without this binding every one of them threw
// `ReferenceError: FieldValue is not defined` at runtime.
const FieldValue = admin.firestore.FieldValue;

// ----------------------------------------------------------------------
//  Structured Logging Helper
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  Sharded rate limiter — the shared implementation in ./rateLimit.js.
//  This module previously carried its own copy that threw a plain `Error`
//  (so clients saw a generic failure instead of `resource-exhausted`) and
//  read 5 shards while the shared limiter reads 10.
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  Parent reply counter — `comments/{parentId}.replies` is a sharded counter
//  incremented by the client at create. Moderation can hide a reply
//  (`isHidden: true`) and the reply reader filters those out, so without a
//  matching decrement the expander promised replies it would never render.
//  The shard layout comes from the one server implementation
//  (`analytics.js#incrementShardedCounter`), which mirrors the client hash.
// ----------------------------------------------------------------------
async function syncParentReplyCount(before, after) {
  const parentId = after?.parentId;
  if (!parentId) return;
  const wasHidden = before?.isHidden === true;
  const isHidden = after?.isHidden === true;
  if (wasHidden === isHidden) return;
  try {
    const { incrementShardedCounter } = require('./analytics.js');
    await incrementShardedCounter(`comments/${parentId}`, 'replies', isHidden ? -1 : 1);
  } catch (error) {
    log('error', 'parent reply counter sync failed', { parentId, error: error.message });
  }
}

// ----------------------------------------------------------------------
// 1. moderateComment (onCreate) – idempotent, per‑user rate limited
// ----------------------------------------------------------------------
exports.moderateComment = functions.firestore
  .document('comments/{commentId}')
  .onCreate(async (snap, context) => {
    const commentData = snap.data();
    const commentId = context.params.commentId;
    const userId = commentData.userId;

    // Skip if no content, not pending, or already moderated (idempotency)
    if (!commentData.content || commentData.moderationStatus !== 'pending' || commentData.moderatedAt) {
      return;
    }

    // Platform kill switch: leave the comment pending for the manual queue.
    if (!(await isFlagEnabled('moderation.auto_review'))) {
      log('warn', 'automated moderation disabled by feature flag', { commentId });
      await snap.ref.update({ moderationStatus: 'pending_manual_review' });
      return;
    }

    try {
      await checkRateLimit(userId, 'moderate', 10, 60000);

      const apiKey = getRuntimeConfig('PERSPECTIVE_API_KEY', 'perspective.api_key');
      if (!apiKey) {
        log('warn', 'Perspective API key missing – marking for manual review', { commentId });
        await snap.ref.update({
          moderationStatus: 'pending_manual_review',
          updatedAt: FieldValue.serverTimestamp(),
        });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(
        `https://commentanalyzer.googleapis.com/v1alpha1/comments:analyze?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            comment: { text: commentData.content },
            languages: ['en', 'ha', 'fr', 'auto'],
            requestedAttributes: { TOXICITY: {} },
          }),
          signal: controller.signal,
        }
      );
      clearTimeout(timeout);

      if (!response.ok) throw new Error(`Perspective API error ${response.status}`);

      const result = await response.json();
      const toxicityScore = result.attributeScores?.TOXICITY?.summaryScore?.value || 0;

      let moderationStatus, isHidden;
      if (toxicityScore > 0.7) {
        moderationStatus = 'rejected';
        isHidden = true;
      } else if (toxicityScore > 0.3) {
        moderationStatus = 'pending_manual_review';
        isHidden = false;
      } else {
        moderationStatus = 'approved';
        isHidden = false;
      }

      await snap.ref.update({
        moderationStatus,
        moderationScore: toxicityScore,
        isHidden,
        moderatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      await syncParentReplyCount(commentData, { ...commentData, isHidden });

      log('info', 'Comment moderated', { commentId, moderationStatus, score: toxicityScore });
    } catch (error) {
      log('error', 'moderateComment failed', { commentId, error: error.message });
      // Fallback – mark for manual review (only if not already processed)
      await snap.ref.update({
        moderationStatus: 'pending_manual_review',
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
    }
  });

// ----------------------------------------------------------------------
// 2. moderateCommentOnUpdate – re‑moderate on edit, with smart skipping
// ----------------------------------------------------------------------
exports.moderateCommentOnUpdate = functions.firestore
  .document('comments/{commentId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data();
    const after = change.after.data();
    const commentId = context.params.commentId;

    // No content change → skip
    if (before.content === after.content) return;

    // If the comment is hidden (rejected / shadowbanned), skip – no point re‑moderating.
    if (before.isHidden) return;

    const content = after.content;
    if (!content) return;
    const userId = after.userId;

    if (!(await isFlagEnabled('moderation.auto_review'))) return;

    try {
      await checkRateLimit(userId, 'moderate', 10, 60000);

      const apiKey = getRuntimeConfig('PERSPECTIVE_API_KEY', 'perspective.api_key');
      if (!apiKey) return;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(
        `https://commentanalyzer.googleapis.com/v1alpha1/comments:analyze?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            comment: { text: content },
            languages: ['en', 'ha', 'fr', 'auto'],
            requestedAttributes: { TOXICITY: {} },
          }),
          signal: controller.signal,
        }
      );
      clearTimeout(timeout);

      if (!response.ok) throw new Error(`Perspective API error ${response.status}`);

      const result = await response.json();
      const toxicityScore = result.attributeScores?.TOXICITY?.summaryScore?.value || 0;

      let moderationStatus, isHidden;
      if (toxicityScore > 0.7) {
        moderationStatus = 'rejected';
        isHidden = true;
      } else if (toxicityScore > 0.3) {
        moderationStatus = 'pending_manual_review';
        isHidden = false;
      } else {
        moderationStatus = 'approved';
        isHidden = false;
      }

      await change.after.ref.update({
        moderationStatus,
        moderationScore: toxicityScore,
        isHidden,
        moderatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      await syncParentReplyCount(change.before.data(), { ...change.after.data(), isHidden });

      log('info', 'Comment re‑moderated after edit', { commentId, moderationStatus, score: toxicityScore });
    } catch (error) {
      log('error', 're‑moderateComment failed', { commentId, error: error.message });
      // Keep previous status – no update
    }
  });

// ----------------------------------------------------------------------
// 3. processMentions – strict 5‑mention limit, batch lookup, Cloud Tasks push
// ----------------------------------------------------------------------
exports.processMentions = functions.firestore
  .document('comments/{commentId}')
  .onCreate(async (snap, context) => {
    const commentData = snap.data();
    const commentId = context.params.commentId;
    const content = commentData.content;

    if (!content || typeof content !== 'string') return;

    const mentions = content.match(/(?:^|[\s([{"'.,!?;:\n\r])@([a-zA-Z0-9_][a-zA-Z0-9_.]*)/g);
    if (!mentions || mentions.length === 0) return;

    let uniqueMentions = [
      ...new Set(
        mentions
          .map((m) => m.replace(/^.*@/, '').replace(/\.+$/, '').toLowerCase())
          .filter((h) => h.length >= 2 && h.length <= 30)
      ),
    ];
    if (uniqueMentions.length === 0) return;

    // Strict enforcement: reject if more than 5 unique mentions
    if (uniqueMentions.length > 5) {
      log('warn', 'Comment rejected – too many mentions', { commentId, count: uniqueMentions.length });
      await snap.ref.update({
        moderationStatus: 'rejected',
        isHidden: true,
        moderationNotes: 'Too many mentions (max 5)',
        updatedAt: FieldValue.serverTimestamp(),
      });
      await syncParentReplyCount(commentData, { ...commentData, isHidden: true });
      return;
    }

    const authorId = commentData.userId;
    const targetId = commentData.targetId || commentData.postId || null;
    const targetType = commentData.targetType || (commentData.postId ? 'post' : null);

    // Per‑user rate limit for mentions (prevents spam)
    try {
      await checkRateLimit(authorId, 'mentions', 5, 60000);
    } catch (error) {
      if (error.message === 'RATE_LIMIT_EXCEEDED') {
        log('warn', 'Mention rate limit exceeded', { authorId, commentId });
        return;
      }
      throw error;
    }

    // Batch read username documents
    const usernameRefs = uniqueMentions.map(u => db.collection('usernames').doc(u));
    const usernameSnaps = await db.getAll(...usernameRefs);

    const mentionedUserIds = [];
    usernameSnaps.forEach(snap => {
      if (snap.exists) {
        const userId = snap.data().userId;
        if (userId && userId !== authorId) {
          mentionedUserIds.push(userId);
        }
      }
    });

    if (mentionedUserIds.length === 0) return;

    // Update the comment document with the resolved mention IDs (optional)
    await snap.ref.update({
      mentionedUserIds,
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});

    // Send push notifications via Cloud Tasks (with fallback)
    const pushPromises = mentionedUserIds.map(userId =>
      enqueuePush(userId, {
        type: 'mention',
        senderId: commentData.userId,
        title: 'You were mentioned in a comment',
        body: `${commentData.userName || `user ${String(commentData.userId).slice(0, 6)}`} mentioned you in a comment`,
        data: {
          senderId: commentData.userId,
          commentId,
          postId: commentData.postId || targetId || null,
          targetType,
          targetId,
          authorId,
          authorName: commentData.userName || `user ${String(commentData.userId).slice(0, 6)}`,
        },
      })
    );
    await Promise.allSettled(pushPromises);

    log('info', 'Mentions processed', { commentId, mentionedCount: mentionedUserIds.length });
  });

// ----------------------------------------------------------------------
// 4. cleanupOldCommentData – scheduled cursor‑safe cleanup
// ----------------------------------------------------------------------
exports.cleanupOldCommentData = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async (_context) => {
    const historyCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const reactionCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const BATCH_COMMENTS = 200;
    let lastDocId = null;
    let totalDeleted = 0;

    while (true) {
      let query = db.collection('comments')
        .orderBy('__name__')
        .limit(BATCH_COMMENTS);

      if (lastDocId) {
        const lastDocSnapshot = await db.collection('comments').doc(lastDocId).get();
        if (!lastDocSnapshot.exists) {
          log('warn', 'Cursor document deleted, restarting from beginning', { lastDocId });
          lastDocId = null;
          continue;
        }
        query = query.startAfter(lastDocSnapshot);
      }

      const commentsSnap = await query.get();
      if (commentsSnap.empty) break;

      for (const commentDoc of commentsSnap.docs) {
        try {
          const historyDeleted = await cleanupSubcollection(
            commentDoc.ref.collection('history'),
            'archivedAt',
            historyCutoff
          );
          const reactionsDeleted = await cleanupSubcollection(
            commentDoc.ref.collection('reactions'),
            'createdAt',
            reactionCutoff
          );
          totalDeleted += historyDeleted + reactionsDeleted;
        } catch (err) {
          log('error', 'Error cleaning comment', { commentId: commentDoc.id, error: err.message });
        }
      }

      lastDocId = commentsSnap.docs[commentsSnap.docs.length - 1].id;
      log('info', 'Cleanup batch processed', {
        batchEndId: lastDocId,
        totalDeletedSoFar: totalDeleted,
      });
    }

    log('info', 'Cleanup complete', { totalDeleted });
    return null;
  });

// ----------------------------------------------------------------------
// 5. deleteOldRateLimitShards – scheduled cleanup (prevents unbounded growth)
// ----------------------------------------------------------------------
//
// Page the `shards` collection group with a cursor instead of one unbounded
// `.get()`: the group spans every `rate_limits/{user_action}/shards/*` document
// (one per user × action × shard), so a single read grows without bound and
// eventually exceeds the 60s function timeout / memory limit — leaving stale
// shards behind exactly as the job was meant to prevent.
exports.deleteOldRateLimitShards = functions.pubsub
  .schedule('every 12 hours')
  .onRun(async (_context) => {
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000); // keep last 2 days
    const PAGE = 500;
    const group = db.collectionGroup('shards');
    let cursor = null;
    let scanned = 0;
    let deleted = 0;
    let batch = db.batch();
    let batchOps = 0;
    const flush = async () => {
      if (batchOps > 0) {
        await batch.commit();
        batch = db.batch();
        batchOps = 0;
      }
    };
    for (;;) {
      let q = group.orderBy('__name__').limit(PAGE);
      if (cursor) q = q.startAfter(cursor);
      const snap = await q.get();
      if (snap.empty) break;
      scanned += snap.size;
      for (const doc of snap.docs) {
        const data = doc.data();
        // `expireAt` is written as a Timestamp by the shared limiter, but a
        // numeric-ms value is tolerated too; `windowStart` is always ms.
        const expMs = data.expireAt
          ? (typeof data.expireAt.toDate === 'function'
              ? data.expireAt.toDate().getTime()
              : (typeof data.expireAt === 'number' ? data.expireAt : null))
          : null;
        const expiredByTs = expMs != null && expMs < cutoff.getTime();
        const expiredByWindow = typeof data.windowStart === 'number' && data.windowStart < cutoff.getTime();
        if (expiredByTs || expiredByWindow) {
          batch.delete(doc.ref);
          batchOps++;
          deleted++;
          if (batchOps >= 450) await flush();
        }
      }
      cursor = snap.docs[snap.docs.length - 1];
      if (snap.size < PAGE) break;
    }
    await flush();
    log('info', 'Old rate limit shards cleaned up', { deleted, scanned });
    return null;
  });

// ----------------------------------------------------------------------
//  Helper: delete all docs in a subcollection where field < cutoff
// ----------------------------------------------------------------------
async function cleanupSubcollection(subRef, fieldName, cutoff, pageSize = 500) {
  let deleted = 0;
  while (true) {
    const q = subRef.where(fieldName, '<', cutoff).limit(pageSize);
    const snap = await q.get();
    if (snap.empty) break;

    const batch = db.batch();
    snap.docs.forEach(doc => batch.delete(doc.ref));
    await batch.commit();

    deleted += snap.size;
  }
  return deleted;
}

// ==================== REQUIRED FIRESTORE INDEXES ====================
/*
  1. Collection group: comments/{commentId}/history
     Fields: archivedAt ASC, __name__ ASC
  2. Collection group: comments/{commentId}/reactions
     Fields: createdAt ASC, __name__ ASC
  3. Collection: rate_limits – no extra indexes needed (sharded)
  4. Collection: usernames – indexed by document ID (batch getAll)
  5. Collection group: shards (for rate limit cleanup) – requires index on `expireAt` and/or `windowStart`
*/
