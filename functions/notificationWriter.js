// functions/notificationWriter.js — trusted server-side in-app notification writes.
//
// `sendNotification` is a client callable with a type allowlist, so a client
// cannot mint a system/financial notification (gift received, payout,
// verification, security alert). A Cloud Function that has *proved* the event
// writes the in-app record through this helper instead, keeping the unread
// counter in step. Helper-only module (no triggers), like auth.js/pushQueue.js.

const admin = require('firebase-admin');
const { randomUUID: uuidv4 } = require('node:crypto');
const { log } = require('./logger');

const NOTIFICATION_SHARDS = 10;

// Preference-controlled notification categories. A type outside this map is a
// transactional notice (security alert, payout, verification) and must never be
// silenced by a preference.
const CATEGORY_PREF_MAP = {
  message: 'directMessages',
  message_request: 'directMessages',
  story_reply: 'directMessages',
  vibe_reply: 'directMessages',
  group_message: 'groupMessages',
  group_join_request: 'groupMessages',
  mention: 'mentions',
  channel_mention: 'mentions',
  community_announcement: 'communityAnnouncements',
  community_activity: 'communityActivity',
  incoming_call: 'callNotifications',
  missed_call: 'callNotifications',
  voice_call: 'callNotifications',
  video_call: 'callNotifications',
  gift_received: 'giftNotifications',
  creator_request: 'creatorRequests',
  royal_announcement: 'royalAnnouncements',
  event_update: 'eventNotifications',
  event_invite: 'eventNotifications',
  event_rsvp: 'eventNotifications',
};

function isDNDActive(dnd, now = new Date()) {
  if (!dnd?.enabled) return false;
  if (dnd.until) {
    const until = new Date(dnd.until);
    if (now < until) return true;
  }
  const timezone = dnd.timezone || 'UTC';
  const formatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: timezone });
  const hour = parseInt(formatter.format(now));
  const start = dnd.start;
  const end = dnd.end;
  if (start <= end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

/**
 * Single delivery gate for every in-app notification, whoever writes it.
 *
 * The category/DND checks used to live only inside the `sendNotification`
 * callable, so every server producer (missed calls, gifts, join approvals)
 * bypassed the recipient's settings — the toggles were theatre for exactly the
 * notifications users most want to silence.
 *
 * @param {string} recipientId
 * @param {string} type
 * @param {'inApp'|'push'} channel
 * @returns {Promise<{ deliver: boolean, reason?: string }>}
 */
async function shouldDeliver(recipientId, type, channel = 'inApp') {
  const prefKey = CATEGORY_PREF_MAP[type];
  const db = admin.firestore();
  let prefs = null;
  try {
    const snap = await db.collection('user_settings').doc(recipientId).get();
    prefs = snap.exists ? snap.data().notificationPreferences : null;
  } catch (err) {
    // Preferences are a refinement, not an authorization boundary. A transient
    // settings read must not drop the notification entirely.
    log('WARNING', 'Notification preference read failed; delivering', {
      recipientId,
      type,
      error: err.message,
    });
    return { deliver: true };
  }
  if (!prefs) return { deliver: true };
  if (channel === 'push' && prefs.push === false) return { deliver: false, reason: 'push_disabled' };
  if (channel === 'inApp' && prefs.inApp === false) return { deliver: false, reason: 'in_app_disabled' };
  if (!prefKey) return { deliver: true }; // transactional notice — never gated
  if (prefs[prefKey] === false) return { deliver: false, reason: `category_${prefKey}_disabled` };
  if (prefs.doNotDisturb?.enabled && isDNDActive(prefs.doNotDisturb)) {
    return { deliver: false, reason: 'DND active' };
  }
  return { deliver: true };
}

/**
 * A block is mutual: neither direction may receive the other party's social
 * notification. Server producers used to write gift/vibe/event notices without
 * consulting the graph, so blocking cut the client-callable path only.
 *
 * @returns {Promise<boolean>}
 */
async function isBlockedPair(db, senderId, recipientId) {
  if (!senderId || senderId === recipientId) return false;
  try {
    const [outgoing, incoming] = await db.getAll(
      db.collection('blocks').doc(`${senderId}_${recipientId}`),
      db.collection('blocks').doc(`${recipientId}_${senderId}`)
    );
    return Boolean(outgoing?.exists || incoming?.exists);
  } catch (err) {
    // A block must cut the notification channel. If the graph cannot be read,
    // fail closed rather than deliver a blocked party's notice.
    log('ERROR', 'Notification block check failed; withholding write', {
      senderId,
      recipientId,
      error: err.message,
    });
    return true;
  }
}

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
  if (await isBlockedPair(db, notificationDoc.senderId, recipientId)) {
    log('INFO', 'Notification suppressed by block', {
      senderId: notificationDoc.senderId,
      recipientId,
      type: notificationDoc.type || 'system',
    });
    return null;
  }
  const gate = await shouldDeliver(recipientId, notificationDoc.type || 'system');
  if (!gate.deliver) return null;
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
      // The read/update rules authorize on the recipient field. Omitting it
      // made every server-written notification unreadable by its own owner.
      recipientId,
      userId: recipientId,
      type: notificationDoc.type || 'system',
      title: notificationDoc.title || 'Notification',
      message: notificationDoc.message || '',
      read: false,
      clicked: false,
      senderId: notificationDoc.senderId || null,
      senderName: notificationDoc.senderName || null,
      senderUsername: notificationDoc.senderUsername || null,
      senderAvatar: notificationDoc.senderAvatar || null,
      senderVerified: Boolean(notificationDoc.senderVerified),
      metadata: notificationDoc.metadata || {},
      // In-app routing target. Persisted because the inbox screen navigates on
      // `actionUrl`; dropping it left `event_update` and similar taps inert.
      // Producers that only put it in `metadata` (video, stories, gifts) get
      // the same validated value lifted onto the document.
      actionUrl: normalizeActionUrl(notificationDoc.actionUrl)
        || normalizeActionUrl(notificationDoc.metadata?.actionUrl)
        || null,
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

module.exports = {
  writeNotification,
  normalizeActionUrl,
  NOTIFICATION_SHARDS,
  shouldDeliver,
  isBlockedPair,
  isDNDActive,
  CATEGORY_PREF_MAP,
};
