'use strict';

// Post engagement counters: authoritative shard reader + the scheduled mirror
// that keeps `posts/{postId}.stats.{likes,comments,shares,saves}` truthful.
//
// Why this module exists (N433):
//   Every like/save/share/comment mutation routes its increment to a sharded
//   `counter_shards` document (client `CountersManager`, inside
//   `firestoreService.toggleLike`/`toggleSave`/`sharePost` and
//   `commentService.createComment`/`deleteComment`). No writer ever updates
//   `posts/{postId}.stats.likes` (etc.) — the field is seeded `0` at create and
//   left there. Server readers that trusted it therefore always saw a
//   fabricated zero:
//     * `feed.js#processScoreUpdates` read `post.likeCount`/`commentCount`/
//       `shareCount`/`viewCount` — top-level fields that are never written at
//       all — so `personalizationScore`/`trendingScore` collapsed to a pure
//       recency ranking (the engagement term was a constant 0), and the feed
//       ranked every post identically regardless of popularity;
//     * `search.js#indexPost` shipped `stats.likes`/`stats.comments` (both
//       stale 0) to the Algolia post index, so content search sorted by a
//       fabricated engagement score of 0.
//
//   The shards are the source of truth. `readPostCounter` sums them (one
//   batched `getAll` RPC) for the paths that must be immediately correct;
//   `aggregatePostCounters` is the eventual-consistency mirror (cursor-paged,
//   bounded per run) that writes the sums back onto `posts/{postId}` so every
//   remaining reader reads a real number — the same model `video.js` uses for
//   `aggregateVideoViews`/`aggregateVideoLikes`.
//
// The shard document id layout MUST stay byte-identical to `hashString()` in
// `src/utils/CountersManager.js` (the client that writes the shards and sums
// them on read). `postCounterSourceGuard.test.js` pins the equality.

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
// Post fields maintained as sharded counters (shard field -> stats field).
// `views` is included: `functions/analytics.js#recordPostView` increments the
// `views` shard for `posts/{id}` and no writer sets `stats.views`, so without
// mirroring it the feed's view-weighted engagement term was a constant 0 (N441).
const POST_COUNTER_FIELDS = ['likes', 'comments', 'shares', 'saves', 'views'];
// Bounded per-run work for the mirror job (cursor-paged).
const POST_MIRROR_BATCH = 200;
// Each post costs up to five aggregation reads; processing posts concurrently
// keeps a 200-post sweep well inside the 5-minute schedule.
const POST_MIRROR_CONCURRENCY = 8;

// Must stay byte-identical to hashString() in src/utils/CountersManager.js.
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
 * Sum the shard documents for every counter field of one post in a single
 * batched `getAll` RPC (no per-field round-trip, no scan).
 *
 * @returns {Promise<Object<string, {value: number, found: number}>>} keyed by field.
 */
async function readPostCounterShards(postId, fields = POST_COUNTER_FIELDS) {
  const docPath = `posts/${postId}`;
  const refs = [];
  const keys = [];
  for (const field of fields) {
    for (let i = 0; i < COUNTER_SHARDS; i++) {
      refs.push(shardRef(docPath, field, i));
      keys.push(field);
    }
  }
  const snaps = await db.getAll(...refs);
  const out = {};
  for (const field of fields) out[field] = { value: 0, found: 0 };
  snaps.forEach((snap, idx) => {
    if (!snap.exists) return;
    const field = keys[idx];
    out[field].value += snap.data().value || 0;
    out[field].found += 1;
  });
  return out;
}

/**
 * Resolve authoritative edge counts for a post where canonical collections exist
 * (`likes`, `saves`, `comments`, `shares`, `viewers`). Fails open to `undefined`
 * on query errors so a transient failure never zeroes an existing counter.
 */
async function readAuthoritativePostCount(postId, field) {
  try {
    let snap = null;
    if (field === 'likes') {
      snap = await db.collection('posts').doc(postId).collection('likes').count().get();
    } else if (field === 'saves') {
      snap = await db.collection('posts').doc(postId).collection('saves').count().get();
    } else if (field === 'comments') {
      snap = await db.collection('comments')
        .where('postId', '==', postId)
        .where('isDeleted', '==', false)
        .count()
        .get();
    } else if (field === 'shares') {
      snap = await db.collection('shares').where('postId', '==', postId).count().get();
    } else if (field === 'views') {
      // Views are counted once per viewer per day, so the authoritative total is
      // the sum of the daily buckets — not the distinct-viewer count, which
      // would reset a returning viewer's later views to zero.
      if (typeof admin.firestore.AggregateField === 'undefined') return undefined;
      snap = await db.collection('posts').doc(postId).collection('daily_stats')
        .aggregate({ total: admin.firestore.AggregateField.sum('views') })
        .get();
      const total = snap?.data?.()?.total;
      return typeof total === 'number' && Number.isFinite(total) ? Math.max(0, total) : undefined;
    }
    const count = snap?.data?.()?.count;
    return typeof count === 'number' && Number.isFinite(count) ? Math.max(0, count) : undefined;
  } catch (err) {
    return undefined;
  }
}

/**
 * Reset drifted/forged shard documents for a post field to the authoritative total
 * (shard 0 holds `authoritativeValue`, shards 1..N-1 are zeroed) so client shard reads
 * converge with the authoritative count and N207 shard-grind inflation cannot persist.
 */
async function reconcilePostFieldShards(docPath, field, authoritativeValue) {
  const batch = db.batch();
  batch.set(shardRef(docPath, field, 0), { value: authoritativeValue }, { merge: false });
  for (let i = 1; i < COUNTER_SHARDS; i++) {
    batch.delete(shardRef(docPath, field, i));
  }
  await batch.commit();
}

/**
 * Scheduled mirror: sum each post's sharded counters, reconcile against
 * authoritative edge collections, and write them onto `posts/{postId}.stats`
 * so ranking/search read real values. Only writes when changed.
 */
exports.aggregatePostCounters = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const cursorRef = db.collection('system').doc('post_counters_cursor');
    const cursorSnap = await cursorRef.get();
    let lastDoc = null;
    if (cursorSnap.exists && cursorSnap.data().lastId) {
      lastDoc = await db.collection('posts').doc(cursorSnap.data().lastId).get();
      if (!lastDoc.exists) lastDoc = null;
    }

    let query = db.collection('posts').orderBy('__name__').limit(POST_MIRROR_BATCH);
    if (lastDoc) query = query.startAfter(lastDoc);
    const snap = await query.get();
    if (snap.empty) {
      // Reached the end of the collection: reset the cursor for the next sweep.
      await cursorRef.set({ lastId: null, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return { processed: 0 };
    }

    await mapWithConcurrency(snap.docs, POST_MIRROR_CONCURRENCY, async (doc) => {
      const postId = doc.id;
      try {
        const docPath = `posts/${postId}`;
        const stats = doc.data().stats || {};
        const patch = {};
        let changed = false;

        const [sums, authCounts] = await Promise.all([
          readPostCounterShards(postId),
          Promise.all(POST_COUNTER_FIELDS.map((field) => readAuthoritativePostCount(postId, field))),
        ]);

        for (let i = 0; i < POST_COUNTER_FIELDS.length; i++) {
          const field = POST_COUNTER_FIELDS[i];
          const { value: shardSum, found } = sums[field];
          const authCount = authCounts[i];

          if (found === 0 && (authCount === undefined || authCount === 0)) continue;

          const value = authCount !== undefined ? authCount : shardSum;

          if (authCount !== undefined && found > 0 && shardSum !== authCount) {
            await reconcilePostFieldShards(docPath, field, authCount);
          }

          if ((stats[field] || 0) !== value) {
            patch[`stats.${field}`] = value;
            changed = true;
          }
        }

        if (changed) {
          patch.updatedAt = FieldValue.serverTimestamp();
          await doc.ref.update(patch);
        }
      } catch (err) {
        // A post deleted mid-sweep (or one transient aggregation failure) must
        // not abort the cursor page; the next sweep retries it.
        log('WARNING', 'post counter mirror skipped a document', { postId, error: err.message });
      }
    });

    const lastProcessedId = snap.docs[snap.docs.length - 1].id;
    // A short page ends the sweep; reset so newly created posts are not parked
    // behind a cursor that already points at the highest id.
    const nextLastId = snap.size < POST_MIRROR_BATCH ? null : lastProcessedId;
    await cursorRef.set({ lastId: nextLastId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { processed: snap.size };
  });

exports.readPostCounterShards = readPostCounterShards;
exports.reconcilePostFieldShards = reconcilePostFieldShards;

