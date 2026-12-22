// functions/dmPolicy.js — the single recipient DM-policy decision.
//
// `users/{uid}.settings.privacy.allowDMs` is written by the Settings screen and
// enforced by `firestore.rules` for direct client writes. Server callables use
// the Admin SDK and bypass those rules, so every server path that creates a
// direct message or sends its push must ask this helper first.
const admin = require('firebase-admin');

function createDmPolicy({ db } = {}) {
  if (!db) throw new Error('createDmPolicy requires a Firestore instance');

  async function isPairBlocked(a, b, transaction = null) {
    if (!a || !b || a === b) return false;
    const read = (q) => (transaction ? transaction.get(q) : q.get());
    const [ab, ba] = await Promise.all([
      read(db.collection('blocks').where('blockerId', '==', a).where('blockedId', '==', b).limit(1)),
      read(db.collection('blocks').where('blockerId', '==', b).where('blockedId', '==', a).limit(1)),
    ]);
    return !ab.empty || !ba.empty;
  }

  async function canSend(senderId, recipientId) {
    if (!senderId || !recipientId || senderId === recipientId) return false;
    if (await isPairBlocked(senderId, recipientId)) return false;

    const recipientSnap = await db.collection('users').doc(recipientId).get();
    if (!recipientSnap.exists) return false;

    // Explicit consent overrides the recipient's DM scope. A recipient who
    // accepted a message request must keep receiving replies even when their
    // policy is 'none'/'friends' and the sender is not a friend; without this
    // the accepted thread's pushes were silently dropped server-side.
    const requestIds = [`${recipientId}_${senderId}`, `${senderId}_${recipientId}`];
    for (const requestId of requestIds) {
      const requestSnap = await db.collection('message_requests').doc(requestId).get().catch(() => null);
      if (requestSnap?.exists && requestSnap.data()?.status === 'accepted') return true;
    }

    const scope = recipientSnap.data()?.settings?.privacy?.allowDMs || 'everyone';
    if (scope === 'none') return false;
    if (scope === 'everyone') return true;

    if (scope === 'friends') {
      const [forward, reverse] = await Promise.all([
        db.collection('follows').where('followerId', '==', senderId).where('followingId', '==', recipientId).limit(1).get(),
        db.collection('follows').where('followerId', '==', recipientId).where('followingId', '==', senderId).limit(1).get(),
      ]);
      return !forward.empty && !reverse.empty;
    }
    if (scope === 'followers') {
      const forward = await db.collection('follows')
        .where('followerId', '==', senderId)
        .where('followingId', '==', recipientId)
        .limit(1)
        .get();
      return !forward.empty;
    }
    return true;
  }

  return { canSend, isPairBlocked };
}

function canSendDirectMessage(senderId, recipientId) {
  return createDmPolicy({ db: admin.firestore() }).canSend(senderId, recipientId);
}

module.exports = { canSendDirectMessage, createDmPolicy };
