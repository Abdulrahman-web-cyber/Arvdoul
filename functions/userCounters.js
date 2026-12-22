// functions/userCounters.js — authoritative reader for the sharded
// follower/following counters, plus the scheduled mirror that keeps the raw
// `users/{uid}` fields truthful.
//
// Why this module exists (N431):
//   `users/{uid}` is seeded with `followerCount: 0` / `followingCount: 0` at
//   signup and NEVER written again — every follow/unfollow mutation routes the
//   increment to a sharded `counter_shards` document (client `CountersManager`,
//   `userService.followUser`/`unfollowUser`/`approveFollowRequest`/`blockUser`).
//   Server readers that trusted the raw field therefore always saw `0`:
//     * the fan-out threshold in feed.js/stories.js (`followerCount > 10000`)
//       never tripped, so a celebrity's post/story was fanned out to every
//       follower — an unbounded write storm the pull model exists to avoid;
//     * the Algolia user index (`search.js`) shipped `followerCount: 0` for
//       every user, so search rendered a fabricated "0 followers".
//
//   The shards are the source of truth. `readUserCounter` sums them (one
//   batched `getAll` RPC) and is used by the decision paths that must be
//   immediately correct. `aggregateUserCounters` is the eventual-consistency
//   mirror that writes the sum back onto `users/{uid}` so every remaining
//   reader (the search index, `socialGraphService`, the profile projection,
//   ranking/monetization) reads a real number instead of a stale zero.
//
// The shard document id layout MUST stay byte-identical to `hashString()` in
// `src/utils/CountersManager.js` (the client that writes the shards and sums
// them on read). `noFabricatedData.test.js` pins the equality.

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { mapWithConcurrency } = require('./concurrency');
const { log } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const COUNTER_SHARDS_COLLECTION = 'counter_shards';
const COUNTER_SHARDS = 10;
// Bounded per-run work for the mirror job (cursor-paged, like the video
// counter aggregators). One batch per run keeps the read cost predictable.
const USER_MIRROR_BATCH = 300;

// Must stay byte-identical to hashString() in src/utils/CountersManager.js:
// both sides derive the shard document id from the logical doc path.
function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

function shardRef(docPath, field, shardIndex) {
  return db.collection(COUNTER_SHARDS_COLLECTION)
    .doc(`${hashString(docPath)}__${field}__${shardIndex}`);
}

/**
 * Sum the shard documents for one user counter.
 *
 * @returns {Promise<{ value: number, found: number }>} `found` is the number of
 *   shard documents that exist. `found === 0` means the counter has never been
 *   incremented (no shards), so callers must fall back to the legacy raw field
 *   rather than reporting a real zero.
 */
async function readUserCounterShards(userId, field) {
  const docPath = `users/${userId}`;
  const refs = [];
  for (let i = 0; i < COUNTER_SHARDS; i++) refs.push(shardRef(docPath, field, i));
  // One batched round-trip for all shards (Admin SDK getAll).
  const snaps = await db.getAll(...refs);
  let value = 0;
  let found = 0;
  for (const snap of snaps) {
    if (snap.exists) {
      value += snap.data().value || 0;
      found++;
    }
  }
  return { value, found };
}

/**
 * Authoritative follower/following count for a user, resolving the legacy raw
 * field only when no shard exists (pre-shard data).
 *
 * @param {string} userId
 * @param {'followerCount'|'followingCount'} field
 * @returns {Promise<number>}
 */
async function readUserCounter(userId, field) {
  if (!userId) return 0;
  const { value, found } = await readUserCounterShards(userId, field);
  if (found > 0) return value;
  // No shards yet: the counter has never been mutated since sharding. Use the
  // stored field (0 for a new account, the real value for pre-shard data).
  const snap = await db.collection('users').doc(userId).get();
  const raw = snap.exists ? snap.data()[field] : null;
  return raw == null ? 0 : Number(raw);
}

async function readAuthoritativeFollowCount(userId, field) {
  try {
    const query = field === 'followerCount'
      ? db.collection('follows').where('followingId', '==', userId)
      : db.collection('follows').where('followerId', '==', userId);
    const snap = await query.count().get();
    const count = snap?.data?.()?.count;
    return typeof count === 'number' && Number.isFinite(count) ? Math.max(0, count) : undefined;
  } catch (err) {
    return undefined;
  }
}

async function reconcileUserCounterShards(userId, field, authoritativeValue) {
  const docPath = `users/${userId}`;
  const batch = db.batch();
  batch.set(shardRef(docPath, field, 0), { value: authoritativeValue }, { merge: false });
  for (let i = 1; i < COUNTER_SHARDS; i++) {
    batch.delete(shardRef(docPath, field, i));
  }
  await batch.commit();
}

/**
 * Scheduled mirror: write the shard sum (reconciled against authoritative
 * `follows` edges) back onto `users/{uid}` so every reader that trusts the raw
 * field sees a real number and forged shard grinds cannot stick. Only writes
 * when the value actually changed, so the `users` onWrite triggers do not churn.
 */
exports.aggregateUserCounters = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async () => {
    const cursorRef = db.collection('system').doc('user_counter_cursor');
    const cursorSnap = await cursorRef.get();
    const lastId = cursorSnap.exists ? cursorSnap.data().lastId : null;

    let query = db.collection('users').orderBy('__name__').limit(USER_MIRROR_BATCH);
    if (lastId) {
      const lastDoc = await db.collection('users').doc(lastId).get();
      if (lastDoc.exists) query = query.startAfter(lastDoc);
    }

    const snapshot = await query.get();
    if (snapshot.empty) {
      // A previous run finished the collection: restart from the top.
      if (lastId) await cursorRef.set({ lastId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { processed: 0 };
    }

    let processed = 0;
    await mapWithConcurrency(snapshot.docs, RECONCILE_CONCURRENCY, async (docSnap) => {
      try {
        const data = docSnap.data();
        const [followers, following, authFollowers, authFollowing] = await Promise.all([
          readUserCounterShards(docSnap.id, 'followerCount'),
          readUserCounterShards(docSnap.id, 'followingCount'),
          readAuthoritativeFollowCount(docSnap.id, 'followerCount'),
          readAuthoritativeFollowCount(docSnap.id, 'followingCount'),
        ]);

        if (authFollowers !== undefined) {
          if (followers.found > 0 && followers.value !== authFollowers) {
            await reconcileUserCounterShards(docSnap.id, 'followerCount', authFollowers);
          }
          if (followers.found > 0 || authFollowers > 0) {
            followers.value = authFollowers;
            followers.found = Math.max(followers.found, 1);
          }
        }

        if (authFollowing !== undefined) {
          if (following.found > 0 && following.value !== authFollowing) {
            await reconcileUserCounterShards(docSnap.id, 'followingCount', authFollowing);
          }
          if (following.found > 0 || authFollowing > 0) {
            following.value = authFollowing;
            following.found = Math.max(following.found, 1);
          }
        }

        const patch = {};
        // Only mirror when a shard exists (or authoritative count > 0), so an
        // empty shard set never overwrites a real legacy value with 0.
        if (followers.found > 0 && data.followerCount !== followers.value) {
          patch.followerCount = followers.value;
        }
        if (following.found > 0 && data.followingCount !== following.value) {
          patch.followingCount = following.value;
        }
        if (Object.keys(patch).length > 0) {
          await docSnap.ref.update(patch);
        }
        processed += 1;
      } catch (err) {
        log('WARNING', 'user counter mirror skipped a user', { userId: docSnap.id, error: err.message });
      }
    });
    const newLastId = snapshot.docs[snapshot.docs.length - 1]?.id || lastId;

    // End of the collection: reset the cursor so the next run starts over.
    await cursorRef.set(
      {
        lastId: snapshot.size < USER_MIRROR_BATCH ? null : newLastId,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { processed };
  });

// Plain helper export (no trigger): merged-out by index.js, required in-process
// by the modules that need an immediately-correct count.
exports.readUserCounter = readUserCounter;

// ----------------------------------------------------------------------
// users/{uid}.postCount (N438)
// ----------------------------------------------------------------------
// `users/{uid}` is seeded `postCount: 0` at signup. The only writer was a
// best-effort CLIENT increment inside `firestoreService.repostPost`, so a
// normal post never moved the count while a repost bumped it — and the field
// was NOT in the server-authoritative denylist, so any owner could `updateDoc`
// it to an arbitrary number (minted standing). It is read by
// `ProfileMetricsGrid`, `QuickAccessPanel`, `AuthContext` and
// `socialGraphService.hydrateProfiles`.
//
// The count is maintained server-side here: a net-delta document trigger counts
// a post toward its author while the post exists and is not soft-deleted. The
// predicate (`isDeleted === false`) is exactly what both the owner's profile
// grid (`getPostsByUser`) and the reconcile query below require, and it matches
// the post read rules (a post without `isDeleted == false` is not listable), so
// the counter can never include content a viewer could not see in the grid.
// A create/publish is `+1`, a delete/unpublish is `-1`, and a re-write that
// leaves the post's liveness unchanged cancels to zero (so a like/comment
// update reads no user doc and writes nothing).
function countsAsPost(post) {
  if (!post) return false;
  return post.isDeleted === false;
}

exports.onPostWrite = functions.firestore
  .document('posts/{postId}')
  .onWrite(async (change) => {
    const before = change.before.exists ? change.before.data() : null;
    const after = change.after.exists ? change.after.data() : null;

    // Net delta per author: -1 if the post counted before, +1 if it counts
    // after. An author change (or a soft delete) is handled by the same delta.
    const deltas = new Map();
    const bump = (uid, delta) => {
      if (typeof uid !== 'string' || !uid || delta === 0) return;
      deltas.set(uid, (deltas.get(uid) || 0) + delta);
    };
    if (countsAsPost(before)) bump(before.authorId, -1);
    if (countsAsPost(after)) bump(after.authorId, +1);

    // A re-write that leaves the post's liveness unchanged (a like/comment/view
    // update, or the scheduled counter mirror) cancels to a zero delta: drop
    // those so no user doc is read or written.
    const entries = [...deltas.entries()].filter(([, delta]) => delta !== 0);
    if (entries.length === 0) return;

    // Only update users that still exist: an update to a missing doc would fail
    // the whole batch, and a deleted account must not get a resurrected counter.
    const uids = entries.map(([uid]) => uid);
    const snaps = await db.getAll(...uids.map((uid) => db.collection('users').doc(uid)));

    const batch = db.batch();
    let writes = 0;
    snaps.forEach((snap, i) => {
      if (!snap.exists) return;
      const delta = deltas.get(uids[i]);
      if (!delta) return;
      batch.update(snap.ref, {
        postCount: FieldValue.increment(delta),
        updatedAt: FieldValue.serverTimestamp(),
      });
      writes += 1;
    });
    if (writes > 0) await batch.commit();
  });

/**
 * Reconcile `users/{uid}.postCount` against the author's real posts.
 *
 * The document trigger keeps the count correct from now on, but two classes of
 * drift predate it: (1) posts created before the trigger existed were never
 * counted, and (2) the removed client increment bumped the count on a *repost*
 * while a normal post never moved it. This cursor-paged job recomputes the true
 * value (a bounded `count()` over `posts where authorId == uid`, no scan) and
 * writes it only when it differs, so a steady-state run costs one read per user
 * and no writes.
 */
const POST_COUNT_RECONCILE_BATCH = 300;
const RECONCILE_CONCURRENCY = 8;
const WRITE_BATCH_LIMIT = 450;

exports.reconcileUserPostCounts = functions.pubsub
  .schedule('every 60 minutes')
  .onRun(async () => {
    const cursorRef = db.collection('system').doc('user_post_count_cursor');
    const cursorSnap = await cursorRef.get();
    const lastId = cursorSnap.exists ? cursorSnap.data().lastId : null;

    let query = db.collection('users').orderBy('__name__').limit(POST_COUNT_RECONCILE_BATCH);
    if (lastId) {
      const lastDoc = await db.collection('users').doc(lastId).get();
      if (lastDoc.exists) query = query.startAfter(lastDoc);
    }

    const snapshot = await query.get();
    if (snapshot.empty) {
      // A previous run finished the collection: restart from the top.
      if (lastId) await cursorRef.set({ lastId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { processed: 0 };
    }

    const reconciledDocs = await mapWithConcurrency(
      snapshot.docs,
      RECONCILE_CONCURRENCY,
      async (docSnap) => {
        try {
          const countSnap = await db.collection('posts')
            .where('authorId', '==', docSnap.id)
            .where('isDeleted', '==', false)
            .count()
            .get();
          const real = countSnap.data().count;
          return docSnap.data().postCount === real ? null : { ref: docSnap.ref, real };
        } catch (err) {
          log('WARNING', 'user post count reconcile skipped a user', {
            userId: docSnap.id,
            error: err.message,
          });
          return null;
        }
      }
    );
    const updates = reconciledDocs.filter(Boolean);

    for (let i = 0; i < updates.length; i += WRITE_BATCH_LIMIT) {
      const batch = db.batch();
      updates.slice(i, i + WRITE_BATCH_LIMIT).forEach(({ ref, real }) => {
        batch.update(ref, { postCount: real, updatedAt: FieldValue.serverTimestamp() });
      });
      await batch.commit();
    }

    const processed = snapshot.size;
    const reconciled = updates.length;
    const newLastId = snapshot.docs[snapshot.docs.length - 1]?.id || lastId;

    await cursorRef.set(
      {
        lastId: snapshot.size < POST_COUNT_RECONCILE_BATCH ? null : newLastId,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { processed, reconciled };
  });

// ----------------------------------------------------------------------
// users/{uid}.friendCount & friend_pairs/{uidA_uidB}
// ----------------------------------------------------------------------
// Authoritative mutual-friend pair maintenance. Creating/deleting a follow edge
// checks the reciprocal edge inside a transaction; when mutual, creates or
// removes `friend_pairs/{sortedPairId}` and atomically updates `friendCount` on
// both `users/{uid}` documents so profile/metrics readers stay O(1).
function friendPairId(uidA, uidB) {
  return [String(uidA || ''), String(uidB || '')].sort().join('_');
}

function friendParticipants(uidA, uidB) {
  return [String(uidA || ''), String(uidB || '')].sort();
}

async function readFriendCount(userId) {
  if (!userId) return 0;
  try {
    const userSnap = await db.collection('users').doc(userId).get();
    if (userSnap.exists && typeof userSnap.data()?.friendCount === 'number') {
      return Math.max(0, userSnap.data().friendCount);
    }
    const pairCountSnap = await db.collection('friend_pairs')
      .where('participants', 'array-contains', userId)
      .count()
      .get();
    return Math.max(0, Number(pairCountSnap?.data?.()?.count || 0));
  } catch (err) {
    return 0;
  }
}

exports.readFriendCount = readFriendCount;

exports.onFollowWrite = functions.firestore
  .document('follows/{followId}')
  .onWrite(async (change) => {
    const before = change.before.exists ? change.before.data() : null;
    const after = change.after.exists ? change.after.data() : null;
    if (before && after) return null;

    const edge = after || before;
    const followerId = edge?.followerId;
    const followingId = edge?.followingId;
    if (!followerId || !followingId || followerId === followingId) return null;

    const pairId = friendPairId(followerId, followingId);
    const participants = friendParticipants(followerId, followingId);
    const pairRef = db.collection('friend_pairs').doc(pairId);
    const reverseEdgeQuery = db.collection('follows')
      .where('followerId', '==', followingId)
      .where('followingId', '==', followerId)
      .limit(1);
    const u1Ref = db.collection('users').doc(participants[0]);
    const u2Ref = db.collection('users').doc(participants[1]);

    if (after && !before) {
      await db.runTransaction(async (tx) => {
        const [revSnap, pairSnap, u1Snap, u2Snap] = await Promise.all([
          tx.get(reverseEdgeQuery),
          tx.get(pairRef),
          tx.get(u1Ref),
          tx.get(u2Ref),
        ]);
        if (revSnap.empty || pairSnap.exists) return;
        tx.set(pairRef, {
          participants,
          createdAt: FieldValue.serverTimestamp(),
        });
        if (u1Snap.exists) {
          tx.update(u1Ref, {
            friendCount: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        if (u2Snap.exists) {
          tx.update(u2Ref, {
            friendCount: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      });
      return null;
    }

    await db.runTransaction(async (tx) => {
      const [pairSnap, revSnap, u1Snap, u2Snap] = await Promise.all([
        tx.get(pairRef),
        tx.get(reverseEdgeQuery),
        tx.get(u1Ref),
        tx.get(u2Ref),
      ]);
      if (!pairSnap.exists) return;
      // The other direction may still exist (including a legacy edge with an
      // arbitrary id); only a pair with no remaining edge stops being friends.
      if (!revSnap.empty) return;
      tx.delete(pairRef);
      if (u1Snap.exists) {
        const prev1 = Number(u1Snap.data()?.friendCount);
        tx.update(u1Ref, {
          friendCount: Number.isFinite(prev1) ? Math.max(0, prev1 - 1) : 0,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      if (u2Snap.exists) {
        const prev2 = Number(u2Snap.data()?.friendCount);
        tx.update(u2Ref, {
          friendCount: Number.isFinite(prev2) ? Math.max(0, prev2 - 1) : 0,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });
    return null;
  });

const FRIEND_COUNT_RECONCILE_BATCH = 200;

exports.reconcileUserFriendCounts = functions.pubsub
  .schedule('every 60 minutes')
  .onRun(async () => {
    const cursorRef = db.collection('system').doc('user_friend_count_cursor');
    const cursorSnap = await cursorRef.get();
    const lastId = cursorSnap.exists ? cursorSnap.data().lastId : null;

    let query = db.collection('users').orderBy('__name__').limit(FRIEND_COUNT_RECONCILE_BATCH);
    if (lastId) {
      const lastDoc = await db.collection('users').doc(lastId).get();
      if (lastDoc.exists) query = query.startAfter(lastDoc);
    }

    const snapshot = await query.get();
    if (snapshot.empty) {
      if (lastId) await cursorRef.set({ lastId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { processed: 0, reconciled: 0 };
    }

    const reconciledDocs = await mapWithConcurrency(
      snapshot.docs,
      RECONCILE_CONCURRENCY,
      async (docSnap) => {
        const uid = docSnap.id;
        try {
          const data = docSnap.data() || {};
          const pairCountSnap = await db.collection('friend_pairs')
            .where('participants', 'array-contains', uid)
            .count()
            .get();
          let real = Math.max(0, Number(pairCountSnap?.data?.()?.count || 0));

          // One-time backfill for legacy accounts that lack friendCount / friend_pairs
          if (typeof data.friendCount !== 'number' && real === 0) {
            const outgoingSnap = await db.collection('follows')
              .where('followerId', '==', uid)
              .limit(300)
              .get();
            if (!outgoingSnap.empty) {
              const targetIds = outgoingSnap.docs
                .map((d) => d.data()?.followingId)
                .filter((tid) => typeof tid === 'string' && tid && tid !== uid);
              for (let i = 0; i < targetIds.length; i += 30) {
                const chunk = targetIds.slice(i, i + 30);
                const revSnap = await db.collection('follows')
                  .where('followingId', '==', uid)
                  .where('followerId', 'in', chunk)
                  .get();
                const reverseIds = new Set(revSnap.docs.map((d) => d.data()?.followerId).filter(Boolean));
                const wb = db.batch();
                let batchWrites = 0;
                chunk.forEach((otherId) => {
                  if (!reverseIds.has(otherId)) return;
                  const participants = friendParticipants(uid, otherId);
                  wb.set(db.collection('friend_pairs').doc(friendPairId(uid, otherId)), {
                    participants,
                    createdAt: FieldValue.serverTimestamp(),
                  }, { merge: true });
                  batchWrites += 1;
                  real += 1;
                });
                if (batchWrites > 0) await wb.commit();
              }
            }
          }

          return data.friendCount === real ? null : { ref: docSnap.ref, real };
        } catch (err) {
          log('WARNING', 'friend count reconcile skipped a user', { userId: uid, error: err.message });
          return null;
        }
      }
    );
    const updates = reconciledDocs.filter(Boolean);

    for (let i = 0; i < updates.length; i += WRITE_BATCH_LIMIT) {
      const batch = db.batch();
      updates.slice(i, i + WRITE_BATCH_LIMIT).forEach(({ ref, real }) => {
        batch.update(ref, { friendCount: real, updatedAt: FieldValue.serverTimestamp() });
      });
      await batch.commit();
    }

    const processed = snapshot.size;
    const reconciled = updates.length;
    const newLastId = snapshot.docs[snapshot.docs.length - 1]?.id || lastId;

    await cursorRef.set(
      {
        lastId: snapshot.size < FRIEND_COUNT_RECONCILE_BATCH ? null : newLastId,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return { processed, reconciled };
  });

