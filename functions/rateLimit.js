// functions/rateLimit.js – SHARED SHARDED RATE LIMITER (extracted from monetization.js)
// O(1)-ish per user+action via 10 shards; TTL-cleanable docs; fail-closed.
const admin = require('firebase-admin');
const functions = require('firebase-functions');

const NUM_RATE_SHARDS = 10;
const RATE_LIMIT_TTL_MS = 60 * 60 * 1000; // 1h — docs expire naturally via window check

async function checkRateLimit(userId, action, maxOps, windowMs = 60000) {
  if (!userId || typeof userId !== 'string') {
    throw new functions.https.HttpsError('unauthenticated', 'Authentication required');
  }
  const now = Date.now();
  const windowStart = now - windowMs;
  const safeUserId = String(userId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  const safeAction = String(action || 'op').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);

  await admin.firestore().runTransaction(async (t) => {
    const parentRef = admin.firestore().collection('rate_limits').doc(`${safeUserId}_${safeAction}`);
    const shardRefs = Array.from({ length: NUM_RATE_SHARDS }, (_, i) =>
      parentRef.collection('shards').doc(String(i))
    );
    const shardSnaps = await Promise.all(shardRefs.map((ref) => t.get(ref)));
    const shards = shardSnaps.map((shardSnap) =>
      shardSnap.exists ? shardSnap.data() : { count: 0, windowStart: 0 }
    );

    const total = shards.reduce((sum, d) => (d.windowStart >= windowStart ? sum + d.count : sum), 0);
    if (total >= maxOps) {
      throw new functions.https.HttpsError('resource-exhausted', 'RATE_LIMIT_EXCEEDED');
    }

    const shardId = Math.floor(Math.random() * NUM_RATE_SHARDS);
    const shardRef = parentRef.collection('shards').doc(String(shardId));
    const shard = shards[shardId];
    const shardWindowStart = shard.windowStart >= windowStart ? shard.windowStart : now;
    const shardCount = shard.windowStart >= windowStart ? (shard.count || 0) + 1 : 1;

    t.set(shardRef, { count: shardCount, windowStart: shardWindowStart });

    // TTL cleanup (best-effort): keep the collection bounded.
    t.set(parentRef, {
      lastAction: admin.firestore.FieldValue.serverTimestamp(),
      expireAt: new Date(now + RATE_LIMIT_TTL_MS),
    }, { merge: true });
  });
}

module.exports = { checkRateLimit, NUM_RATE_SHARDS, RATE_LIMIT_NUM_SHARDS: NUM_RATE_SHARDS };
