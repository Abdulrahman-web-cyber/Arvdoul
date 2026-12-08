'use strict';

// Server-side progression safety net.
//
// The client calls `awardExperience` after a post/comment/story is written, but
// that is a best-effort network call: an offline client, a closed tab or a
// transient callable failure meant the action was persisted while its XP was
// never credited (the reported "XP never adds" symptom). These document
// triggers re-derive the award from the persisted document itself. Every award
// is keyed by the document id through `awardXp`'s idempotency ledger, so the
// trigger and the client call cannot double-pay.

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { awardXpSafe } = require('./xpAward');

if (!admin.apps.length) {
  admin.initializeApp();
}

function isPublishedPost(post) {
  if (!post || post.isDeleted === true) return false;
  if (!post.authorId) return false;
  const status = String(post.status || 'published').toLowerCase();
  return status === 'published' || status === 'active';
}

exports.onPostProgression = functions.firestore
  .document('posts/{postId}')
  .onWrite(async (change) => {
    const before = change.before.exists ? change.before.data() : null;
    const after = change.after.exists ? change.after.data() : null;
    if (!isPublishedPost(after)) return null;
    if (isPublishedPost(before)) return null;
    return awardXpSafe(after.authorId, 'post_created', { source: change.after.id });
  });

exports.onCommentProgression = functions.firestore
  .document('comments/{commentId}')
  .onCreate(async (snap) => {
    const comment = snap.data() || {};
    if (!comment.userId || comment.isHidden === true) return null;
    return awardXpSafe(comment.userId, 'comment_created', { source: snap.id });
  });

exports.onStoryProgression = functions.firestore
  .document('stories/{storyId}')
  .onWrite(async (change) => {
    const before = change.before.exists ? change.before.data() : null;
    const after = change.after.exists ? change.after.data() : null;
    if (!after || after.isDeleted === true || !after.userId) return null;
    const beforeLive = Boolean(before && before.isDeleted !== true && before.status !== 'scheduled');
    const afterLive = after.status !== 'scheduled';
    if (beforeLive || !afterLive) return null;
    return awardXpSafe(after.userId, 'story_created', { source: change.after.id });
  });

exports.onFollowProgression = functions.firestore
  .document('follows/{edgeId}')
  .onCreate(async (snap) => {
    const edge = snap.data() || {};
    const follower = edge.followerId;
    const following = edge.followingId;
    if (!follower || !following || follower === following) return null;
    return awardXpSafe(following, 'follow_received', { source: follower });
  });

exports.onLikeProgression = functions.firestore
  .document('posts/{postId}/likes/{userId}')
  .onCreate(async (snap, context) => {
    const { postId, userId } = context.params || {};
    if (!postId || !userId) return null;
    const postSnap = await admin.firestore().doc(`posts/${postId}`).get().catch(() => null);
    if (!postSnap || !postSnap.exists) return null;
    const post = postSnap.data() || {};
    const authorId = post.authorId;
    if (!authorId || authorId === userId || post.isDeleted === true) return null;
    return awardXpSafe(authorId, 'like_received', { source: `${postId}_${userId}` });
  });

