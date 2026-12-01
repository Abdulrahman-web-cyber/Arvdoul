// functions/notificationWriter.js — trusted server-side in-app notification writes.
//
// `sendNotification` is a client callable with a type allowlist, so a client
// cannot mint a system/financial notification (gift received, payout,
// verification, security alert). A Cloud Function that has *proved* the event
// writes the in-app record through this helper instead, keeping the unread
// counter in step. Helper-only module (no triggers), like auth.js/pushQueue.js.

const admin = require('firebase-admin');
const { v4: uuidv4 } = require('uuid');

const NOTIFICATION_SHARDS = 10;

/**
 * Normalize an in-app routing target. Only a same-origin absolute path is
 * accepted: a client must not be able to hand a recipient an external or
 * scheme URL (`https://…`, `//host`, `javascript:`), or a value that could be
 * interpreted as one after navigation.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeActionUrl(value) {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('/')) return null;
  if (value.startsWith('//')) return null;
  if (/[\s\\]/.test(value)) return null;
  return value;
}

/**
 * Write an in-app notification for `recipientId` and bump their unread shard.
 *
 * @param {string} recipientId
 * @param {object} notificationDoc type/title/message/senderId/senderName/metadata/id
 * @returns {Promise<string>} the notification id
 */
async function writeNotification(recipientId, notificationDoc = {}) {
  if (!recipientId) throw new Error('writeNotification requires a recipientId');
  const db = admin.firestore();
  const FieldValue = admin.firestore.FieldValue;
  const notificationId = notificationDoc.id || uuidv4();
  const notifRef = db.collection('users').doc(recipientId).collection('notifications').doc(notificationId);

  // Transactional: a retried callable (or an at-least-once trigger) that carries
  // the same deterministic id must not create a second record or bump the unread
  // counter twice. Both writes commit together or not at all.
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(notifRef);
    if (existing.exists) return;
    tx.set(notifRef, {
      id: notificationId,
      type: notificationDoc.type || 'system',
      title: notificationDoc.title || 'Notification',
      message: notificationDoc.message || '',
      read: false,
      clicked: false,
      senderId: notificationDoc.senderId || null,
      senderName: notificationDoc.senderName || null,
      metadata: notificationDoc.metadata || {},
      // In-app routing target. Persisted because the inbox screen navigates on
      // `actionUrl`; dropping it left `event_update` and similar taps inert.
      actionUrl: notificationDoc.actionUrl || null,
      createdAt: FieldValue.serverTimestamp(),
    });
    const shardIndex = Math.floor(Math.random() * NOTIFICATION_SHARDS);
    tx.set(
      db.collection('notification_counters').doc(`${recipientId}_shard_${shardIndex}`),
      { count: FieldValue.increment(1) },
      { merge: true }
    );
  });

  return notificationId;
}

module.exports = { writeNotification, normalizeActionUrl, NOTIFICATION_SHARDS };
