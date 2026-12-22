// functions/giftPolicy.js — the single recipient gift-policy check.
//
// `settings.privacy.whoCanSendGifts` is read by every coin-moving gift/tip
// path (post, chat, live, video, creator tip). Keeping one implementation
// means a new path cannot enforce only `none` or skip the friends check.
//
// A block is mutual: neither party may move coins to the other. `sendMessageGift`
// used to be the only path that checked it, so a blocked user could still gift a
// post, a live stream or a creator tip. The check lives here so every caller —
// and any future one — inherits it.
const admin = require('firebase-admin');
const functions = require('firebase-functions');

function createGiftPolicy({ db } = {}) {
  if (!db) throw new Error('createGiftPolicy requires a Firestore instance');

  async function assertAllowed(recipientUid, senderUid, { recipientData = null, transaction = null } = {}) {
    if (!recipientUid || !senderUid || recipientUid === senderUid) return;

    const read = (q) => (transaction ? transaction.get(q) : q.get());
    const [blockOut, blockIn] = await Promise.all([
      read(db.collection('blocks').where('blockerId', '==', senderUid).where('blockedId', '==', recipientUid).limit(1)),
      read(db.collection('blocks').where('blockerId', '==', recipientUid).where('blockedId', '==', senderUid).limit(1)),
    ]);
    if (!blockOut.empty || !blockIn.empty) {
      throw new functions.https.HttpsError('permission-denied', 'Gifting is unavailable between blocked accounts.');
    }

    const data = recipientData
      ?? (transaction
        ? (await transaction.get(db.collection('users').doc(recipientUid))).data()
        : (await db.collection('users').doc(recipientUid).get()).data());
    if (!data) {
      throw new functions.https.HttpsError('not-found', 'Gift recipient not found.');
    }
    const scope = data.settings?.privacy?.whoCanSendGifts || 'everyone';
    if (scope === 'none') {
      throw new functions.https.HttpsError('permission-denied', 'Recipient has disabled incoming gifts.');
    }
    if (scope === 'friends') {
      const [forward, reverse] = await Promise.all([
        read(db.collection('follows').where('followerId', '==', senderUid).where('followingId', '==', recipientUid).limit(1)),
        read(db.collection('follows').where('followerId', '==', recipientUid).where('followingId', '==', senderUid).limit(1)),
      ]);
      if (forward.empty || reverse.empty) {
        throw new functions.https.HttpsError('permission-denied', 'Only friends can send gifts to this recipient.');
      }
    }
  }

  return { assertAllowed };
}

function assertGiftPolicyAllowed(recipientUid, senderUid, options) {
  return createGiftPolicy({ db: admin.firestore() }).assertAllowed(recipientUid, senderUid, options);
}

module.exports = { assertGiftPolicyAllowed, createGiftPolicy };
