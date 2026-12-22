'use strict';

// Server-computed engagement metrics for a user (N432).
//
// `ACHIEVEMENTS_CATALOG` / `TITLES_CATALOG` criteria are evaluated against
// metric fields on `users/{uid}` (`commentsCount`, `pollVotesCount`,
// `profilesVisitedCount`, `giftsSentCount`, `hostedLive`, `likesCount`,
// `friendsCount`, `lifetimeCoinsEarned`, …). No writer ever populates those
// fields, so the evaluators read a permanent `0` and the affected achievements
// and titles can never be earned — an advertised-but-dead feature.
//
// This module computes the metrics that have a real, cheap source: a bounded
// aggregation over the collections the platform actually writes. Each metric is
// best-effort (a failure leaves it `undefined`, which the evaluators treat as
// unmet — fail-closed, never a fabricated pass).
//
// Metrics with no cheap source are deliberately NOT computed here and remain
// documented blockers (see the N432 ledger entry):
//   * `friendsCount` — mutual-follow intersection, not a single collection.
//   * `lifetimeCoinsEarned` / `hasPassport` / `isPioneer` — need a product
//     definition or a signup-cutoff constant that does not exist yet.

const admin = require('firebase-admin');

function db() {
  return admin.firestore();
}

async function safeCount(query) {
  try {
    const snap = await query.count().get();
    return snap.data().count;
  } catch (err) {
    return undefined;
  }
}

async function safeSum(query, field) {
  try {
    const snap = await query.aggregate({ total: { sum: field } }).get();
    const total = snap.data().total;
    return typeof total === 'number' ? total : undefined;
  } catch (err) {
    return undefined;
  }
}

async function safeFriendsCount(uid) {
  try {
    const userSnap = await db().collection('users').doc(uid).get();
    if (userSnap.exists && typeof userSnap.data()?.friendCount === 'number') {
      return Math.max(0, userSnap.data().friendCount);
    }
    const pairCountSnap = await db()
      .collection('friend_pairs')
      .where('participants', 'array-contains', uid)
      .count()
      .get();
    const pairCount = Number(pairCountSnap?.data?.()?.count);
    if (Number.isFinite(pairCount) && pairCount > 0) {
      return pairCount;
    }

    const outgoingSnap = await db()
      .collection('follows')
      .where('followerId', '==', uid)
      .limit(100)
      .get();
    if (outgoingSnap.empty) return 0;
    const targetIds = [];
    for (const d of outgoingSnap.docs) {
      const tid = d.data()?.followingId;
      if (typeof tid === 'string' && tid && tid !== uid) targetIds.push(tid);
    }
    if (targetIds.length === 0) return 0;
    // Actor-field reads: legacy follow rows can carry an arbitrary id (N842).
    let mutual = 0;
    for (let i = 0; i < targetIds.length; i += 30) {
      const chunk = targetIds.slice(i, i + 30);
      const revSnap = await db().collection('follows')
        .where('followingId', '==', uid)
        .where('followerId', 'in', chunk)
        .get();
      mutual += revSnap.size;
    }
    return mutual;
  } catch (err) {
    return undefined;
  }
}

/**
 * Compute the real engagement metrics for a user.
 * @param {string} uid
 * @returns {Promise<Object>} only the metrics that could be resolved
 */
async function computeUserMetrics(uid) {
  if (!uid) return {};
  const metrics = {};

  const [
    commentsCount,
    standalonePollVotesCount,
    postPollVotesCount,
    profilesVisitedCount,
    giftsSentCount,
    postsCount,
    likesCount,
    storiesCount,
    vibeReactionsCount,
    vibeRepliesCount,
    vibeGiftsSentCount,
    vibeStories100Views,
    totalCredits,
    totalPurchases,
    friendsCount,
  ] = await Promise.all([
    safeCount(db().collection('comments').where('userId', '==', uid)),
    safeCount(db().collection('poll_votes').where('userId', '==', uid)),
    // Post-embedded polls record one marker per voted post (multi-choice polls
    // store several option votes but are still one poll).
    safeCount(db().collection('users').doc(uid).collection('post_poll_votes')),
    safeCount(db().collection('profile_views').where('viewerId', '==', uid)),
    safeCount(db().collection('gift_transactions').where('senderId', '==', uid)),
    safeCount(db().collection('posts').where('authorId', '==', uid)),
    // Total likes across the author's posts. `posts.stats.likes` is a real
    // number now that `aggregatePostCounters` mirrors the sharded counter onto
    // it (N433); before that it was a permanent 0.
    safeSum(db().collection('posts').where('authorId', '==', uid), 'stats.likes'),
    safeCount(db().collection('stories').where('userId', '==', uid)),
    safeCount(db().collectionGroup('reactions').where('userId', '==', uid).where('targetType', '==', 'vibe')),
    safeCount(db().collection('story_replies').where('userId', '==', uid)),
    safeCount(db().collection('gift_transactions').where('senderId', '==', uid).where('giftContext', '==', 'vibe')),
    safeCount(db().collection('stories').where('userId', '==', uid).where('stats.views', '>=', 100)),
    safeSum(db().collection('coin_transactions').where('userId', '==', uid).where('type', '==', 'credit'), 'amount'),
    safeSum(db().collection('coin_transactions').where('userId', '==', uid).where('reason', '==', 'purchase'), 'amount'),
    safeFriendsCount(uid),
  ]);

  if (commentsCount !== undefined) metrics.commentsCount = commentsCount;
  if (standalonePollVotesCount !== undefined || postPollVotesCount !== undefined) {
    metrics.pollVotesCount = (standalonePollVotesCount || 0) + (postPollVotesCount || 0);
  }
  if (profilesVisitedCount !== undefined) metrics.profilesVisitedCount = profilesVisitedCount;
  if (giftsSentCount !== undefined) metrics.giftsSentCount = giftsSentCount;
  if (postsCount !== undefined) metrics.postsCount = postsCount;
  if (likesCount !== undefined) metrics.likesCount = likesCount;
  if (storiesCount !== undefined) metrics.storiesCount = storiesCount;
  if (vibeReactionsCount !== undefined) metrics.vibeReactionsCount = vibeReactionsCount;
  if (vibeRepliesCount !== undefined) metrics.vibeRepliesCount = vibeRepliesCount;
  if (vibeGiftsSentCount !== undefined) metrics.vibeGiftsSentCount = vibeGiftsSentCount;
  if (vibeStories100Views !== undefined) metrics.vibeViewsMax = vibeStories100Views > 0 ? 100 : 0;
  if (friendsCount !== undefined) metrics.friendsCount = friendsCount;
  if (totalCredits !== undefined && totalPurchases !== undefined) {
    metrics.lifetimeCoinsEarned = Math.max(0, totalCredits - totalPurchases);
  }

  try {
    const liveSnap = await db().collection('live_streams').where('userId', '==', uid).limit(1).get();
    metrics.hostedLive = !liveSnap.empty;
  } catch (err) {
    // leave `hostedLive` undefined (unmet)
  }

  return metrics;
}

module.exports = { computeUserMetrics };
