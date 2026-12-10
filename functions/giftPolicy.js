// functions/giftPolicy.js — the single recipient gift-policy check.
//
// `settings.privacy.whoCanSendGifts` is read by every coin-moving gift/tip
// path (post, chat, live, video, creator tip). Keeping one implementation
// means a new path cannot enforce only `none` or skip the friends check.
const admin = require('firebase-admin');
const functions = require('firebase-functions');

async function assertGiftPolicyAllowed(recipientUid, senderUid, { recipientData = null, transaction = null } = {}) {
  if (!recipientUid || !senderUid || recipientUid === senderUid) return;
  const db = admin.firestore();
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
    const refs = [
      db.doc(`follows/${senderUid}_${recipientUid}`),
      db.doc(`follows/${recipientUid}_${senderUid}`),
    ];
    const snaps = transaction ? await transaction.getAll(...refs) : await db.getAll(...refs);
    if (!snaps.every((snap) => snap.exists)) {
      throw new functions.https.HttpsError('permission-denied', 'Only friends can send gifts to this recipient.');
    }
  }
}

module.exports = { assertGiftPolicyAllowed };
