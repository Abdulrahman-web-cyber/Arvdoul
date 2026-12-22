// functions/postAccess.js
// Visibility decision for a callable that reads or writes a child of a post
// (`poll`, `question.answers`, `answer_votes`).
//
// Callables bypass `firestore.rules`. Without this check a signed-in user who
// knows a post id could vote on a poll, answer a question or read answer
// results on a deleted, unpublished, followers-only, friends-only,
// private-author or blocked post. The decision mirrors `postDataReadable()` in
// `firestore.rules`; keep the two in step.
const functions = require('firebase-functions');

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function createPostAccess({ db, now = () => Date.now() } = {}) {
  if (!db) throw new Error('createPostAccess requires a Firestore instance');

  const notFound = () => new functions.https.HttpsError('not-found', 'Post not found');
  const denied = () => new functions.https.HttpsError('permission-denied', 'This post is not available to you');

  // Graph edges are keyed by actor fields, not the canonical `{a}_{b}` id:
  // legacy rows can carry an arbitrary document id (N842). A point read of the
  // canonical id therefore missed a real block/follow and made this gate both
  // over-permissive (blocked viewer) and under-permissive (real follower).
  async function edgeExists(t, collection, actorField, idField, actor, target) {
    const snap = await t.get(
      db.collection(collection)
        .where(actorField, '==', actor)
        .where(idField, '==', target)
        .limit(1)
    );
    return !snap.empty;
  }

  /**
   * Throws when `uid` may not vote on (or read the results of) this post's poll.
   * All reads go through the caller's transaction so the decision is made
   * against the same snapshot the vote is written to.
   */
  async function assertVisible(t, post, uid, { skipBlocks = false } = {}) {
    if (!post || typeof post !== 'object' || !post.authorId) throw notFound();
    if (post.isDeleted !== false) throw notFound();
    const expiresAt = toDate(post.expiresAt);
    if (expiresAt && expiresAt.getTime() <= now()) throw notFound();
    if (post.status !== 'published') throw notFound();

    if (post.authorId === uid) return;

    // A block hides the post in both directions. A caller that already proved
    // the pair is unblocked (the view counter) skips the duplicate reads.
    if (!skipBlocks) {
      const [blocked, blockedBy] = await Promise.all([
        edgeExists(t, 'blocks', 'blockerId', 'blockedId', uid, post.authorId),
        edgeExists(t, 'blocks', 'blockerId', 'blockedId', post.authorId, uid),
      ]);
      if (blocked || blockedBy) throw denied();
    }

    const visibility = post.visibility;
    if (visibility === 'community') {
      if (!post.communityId) throw notFound();
      const communitySnap = await t.get(db.collection('communities').doc(post.communityId));
      if (!communitySnap.exists) throw notFound();
      const community = communitySnap.data() || {};
      const isMember = Boolean(community.members && community.members[uid]);
      const privacy = community.privacy || 'public';
      if (privacy !== 'public' && !isMember) throw denied();
      return;
    }

    if (visibility !== 'public' && visibility !== 'followers' && visibility !== 'friends') throw denied();

    // `authorIsPrivate` must be exactly `false` to count as public, matching
    // `authorContentVisibleFor()`; a missing flag fails closed.
    const needsFollow = visibility === 'followers'
      || visibility === 'friends'
      || post.authorIsPrivate !== false;
    if (needsFollow) {
      const follow = await edgeExists(t, 'follows', 'followerId', 'followingId', uid, post.authorId);
      if (!follow) throw denied();
    }
    if (visibility === 'friends') {
      const reverse = await edgeExists(t, 'follows', 'followerId', 'followingId', post.authorId, uid);
      if (!reverse) throw denied();
    }
  }

  return { assertVisible };
}

module.exports = { createPostAccess };
