// functions/postLifecycle.js
//
// The composer exposes an "Auto-Archive / Expiration Date". `firestoreService`
// stamps it as `posts/{id}.expiresAt`, and `functions/postAccess.js` already
// treats a past value as not-found, but nothing ever archived the document:
// expired posts stayed in every feed, profile grid and engagement counter until
// a human deleted them. This bounded sweeper is the missing writer.
//
// It soft-deletes only (`isDeleted: true`), which is the field every post read
// rule and feed query already gates on, and lets `functions/userCounters.js`
// apply the normal post-count delta.

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { log } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const EXPIRED_BATCH_LIMIT = 100;

function createPostExpirySweeper({
  database = db,
  fieldValue = FieldValue,
  now = () => admin.firestore.Timestamp.now(),
  limit = EXPIRED_BATCH_LIMIT,
} = {}) {
  return async function archiveExpiredPosts() {
    const snapshot = await database.collection('posts')
      .where('isDeleted', '==', false)
      .where('expiresAt', '<=', now())
      .orderBy('expiresAt', 'asc')
      .limit(limit)
      .get();

    let archived = 0;
    let failed = 0;
    for (const doc of snapshot.docs || []) {
      const post = doc.data() || {};
      if (post.isDeleted === true) continue;
      try {
        await doc.ref.update({
          isDeleted: true,
          deletionReason: 'expired',
          deletedAt: fieldValue.serverTimestamp(),
          updatedAt: fieldValue.serverTimestamp(),
        });
        archived += 1;
      } catch (error) {
        failed += 1;
        log('ERROR', 'Expired-post archive failed', { postId: doc.id, error: error?.message });
      }
    }
    return { scanned: snapshot.size || 0, archived, failed };
  };
}

exports.archiveExpiredPosts = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    try {
      const result = await createPostExpirySweeper()();
      if (result.archived > 0 || result.failed > 0) {
        log('INFO', 'Expired-post archive batch completed', result);
      }
    } catch (error) {
      log('ERROR', 'Expired-post scan failed', { error: error?.message });
    }
    return null;
  });

exports.createPostExpirySweeper = createPostExpirySweeper;
