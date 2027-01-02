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

// Social activity that repeats on one target collapses into a single inbox row
// ("Alice and 3 others liked your post"). Every like used to be its own row, so
// a popular post produced hundreds of inbox documents, hundreds of unread
// counter increments and a notification list nobody can read. A transactional
// notice (payout, security alert, verification) is never aggregated.
const AGGREGATABLE_TYPES = new Set([
  'like', 'post_like', 'story_like', 'vibe_like', 'reaction',
  'comment', 'post_comment', 'mention', 'tag', 'follow',
]);
const AGGREGATION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AGGREGATED_ACTORS = 3;
const MAX_ACTOR_COUNT = 999;

/** The object a social notification is about; aggregation is per (type, target). */
function aggregateTarget(metadata = {}, type = '') {
  const target = metadata.postId || metadata.videoId || metadata.storyId || metadata.vibeId
    || metadata.commentId || metadata.liveStreamId || metadata.communityId
    || metadata.targetId || null;
  // A follow has no content target, but a popular account must not get one
  // inbox row per follower. Use one stable bucket for the account's follows.
  if (!target && type === 'follow') return 'followers';
  return target;
}

// Preference-controlled notification categories. A type outside this map is a
// transactional notice (security alert, payout, verification) and must never be
// silenced by a preference.
// Transactional notices that must not be silenced by quiet hours. Every other
// type (including social likes/follows/live-start) honours DND; a missing
// category entry is not proof that a notice is transactional.
const DND_EXEMPT_TYPES = new Set([
  'security_alert',
  'payment_received',
  'withdrawal_approved',
  'withdrawal_rejected',
  'payout_approved',
  'payout_rejected',
  'verification',
  'verification_approved',
  'verification_rejected',
  'purchase',
  'tip',
  'tip_received',
  'content_removed',
  'account_warning',
  'account_restored',
  'support_reply',
]);

const CATEGORY_PREF_MAP = {
  message: 'directMessages',
  message_request: 'directMessages',
  story_reply: 'directMessages',
  vibe_reply: 'directMessages',
  group_message: 'groupMessages',
  group_join_request: 'groupMessages',
  group_join_decision: 'groupMessages',
  mention: 'mentions',
  channel_mention: 'mentions',
  likes: 'likes',
  like: 'likes',
  post_like: 'likes',
  story_like: 'likes',
  vibe_like: 'likes',
  vibe_reaction: 'likes',
  reaction: 'likes',
  follow: 'followers',
  follow_request: 'followers',
  follow_accepted: 'followers',
  friend_request: 'followers',
  friend_accepted: 'followers',
  // "Mentions & replies" is the toggle users see; replies and Q&A answers are
  // replies, so they must honour it instead of bypassing every category.
  comment: 'mentions',
  post_comment: 'mentions',
  reply: 'mentions',
  answer: 'mentions',
  answer_accepted: 'mentions',
  community_announcement: 'communityAnnouncements',
  community_activity: 'communityActivity',
  incoming_call: 'callNotifications',
  missed_call: 'callNotifications',
  voice_call: 'callNotifications',
  video_call: 'callNotifications',
  gift_received: 'giftNotifications',
  gift: 'giftNotifications',
  tip: 'giftNotifications',
  tip_received: 'giftNotifications',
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
  // `hourCycle: 'h23'` is the portable 0-23 form; `hour12: false` renders
  // midnight as "24" on some ICU builds, which silently disabled a DND window
  // that starts at 00:00 (same defect fixed client-side in notificationsService).
  const formatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: timezone });
  const hour = parseInt(formatter.format(now), 10) % 24;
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
  if (prefKey && prefs[prefKey] === false) {
    return { deliver: false, reason: `category_${prefKey}_disabled` };
  }
  if (!DND_EXEMPT_TYPES.has(type) && prefs.doNotDisturb?.enabled && isDNDActive(prefs.doNotDisturb)) {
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
    const [outgoing, incoming] = await Promise.all([
      db.collection('blocks').where('blockerId', '==', senderId).where('blockedId', '==', recipientId).limit(1).get(),
      db.collection('blocks').where('blockerId', '==', recipientId).where('blockedId', '==', senderId).limit(1).get(),
    ]);
    return !outgoing.empty || !incoming.empty;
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
 * A mute is a viewer preference: the muter must not receive the muted party's
 * social notifications (or an unread badge for a row the inbox then hides).
 * Transactional notices are exempt, matching DND.
 */
async function isMutedPair(db, recipientId, senderId) {
  if (!recipientId || !senderId || recipientId === senderId) return false;
  try {
    const snap = await db.collection('mutes')
      .where('muterId', '==', recipientId)
      .where('mutedId', '==', senderId)
      .limit(1)
      .get();
    return !snap.empty;
  } catch (err) {
    // A preference read failure must not drop notifications.
    log('WARNING', 'Notification mute check failed; delivering', {
      recipientId,
      senderId,
      error: err.message,
    });
    return false;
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
  const type = notificationDoc.type || 'system';
  if (await isBlockedPair(db, notificationDoc.senderId, recipientId)) {
    log('INFO', 'Notification suppressed by block', {
      senderId: notificationDoc.senderId,
      recipientId,
      type: notificationDoc.type || 'system',
    });
    return null;
  }
  if (!DND_EXEMPT_TYPES.has(type) && await isMutedPair(db, recipientId, notificationDoc.senderId)) {
    log('INFO', 'Notification suppressed by mute', {
      senderId: notificationDoc.senderId,
      recipientId,
      type,
    });
    return null;
  }
  const gate = await shouldDeliver(recipientId, type);
  if (!gate.deliver) return null;
  const FieldValue = admin.firestore.FieldValue;
  const target = aggregateTarget(notificationDoc.metadata, type);
  // Aggregatable social activity gets a deterministic id so a repeat on the same
  // target is an update of one row, never a second document. An explicit id
  // (a caller that needs idempotency for a specific event) always wins.
  const canAggregate = Boolean(
    !notificationDoc.id && target && AGGREGATABLE_TYPES.has(type)
  );
  const notificationId = notificationDoc.id
    || (canAggregate ? `agg_${type}_${target}`.slice(0, 1400) : uuidv4());
  const notifRef = db.collection('users').doc(recipientId).collection('notifications').doc(notificationId);
  const actor = notificationDoc.senderId
    ? {
      id: notificationDoc.senderId,
      name: notificationDoc.senderName || null,
      avatar: notificationDoc.senderAvatar || null,
    }
    : null;

  const bumpUnread = (tx) => {
    const shardIndex = Math.floor(Math.random() * NOTIFICATION_SHARDS);
    tx.set(
      db.collection('notification_counters').doc(`${recipientId}_shard_${shardIndex}`),
      { count: FieldValue.increment(1) },
      { merge: true }
    );
  };

  // Transactional: a retried callable (or an at-least-once trigger) that carries
  // the same deterministic id must not create a second record or bump the unread
  // counter twice. Both writes commit together or not at all.
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(notifRef);
    if (existing.exists) {
      const data = existing.data() || {};
      // A non-aggregatable id is idempotent: a retry is a no-op.
      if (!canAggregate || data.actorCount === undefined) return;
      const createdMs = Number(data.createdAtMs)
        || (typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : 0)
        || Date.now();
      const withinWindow = Date.now() - createdMs <= AGGREGATION_WINDOW_MS;
      const actorCount = Number(data.actorCount) || 1;
      if (!withinWindow || actorCount >= MAX_ACTOR_COUNT) return;

      const actors = Array.isArray(data.actors) ? data.actors : [];
      const alreadyCounted = Boolean(actor && actors.some((a) => a && a.id === actor.id));
      const nextActors = actor && !alreadyCounted
        ? [...actors, actor].slice(-MAX_AGGREGATED_ACTORS)
        : actors;
      const patch = {
        actors: nextActors,
        actorCount: alreadyCounted ? actorCount : actorCount + 1,
        senderId: actor?.id || data.senderId || null,
        senderName: actor?.name || data.senderName || null,
        senderAvatar: actor?.avatar || data.senderAvatar || null,
        lastActorId: actor?.id || data.lastActorId || null,
        lastActorName: actor?.name || data.lastActorName || null,
        lastActorAvatar: actor?.avatar || data.lastActorAvatar || null,
        // Follow rows aggregate under one bucket; keep the tap pointing at the
        // newest actor instead of the first follower who created the row.
        actionUrl: normalizeActionUrl(notificationDoc.actionUrl)
          || normalizeActionUrl(notificationDoc.metadata?.actionUrl)
          || data.actionUrl
          || null,
        metadata: notificationDoc.metadata || data.metadata || {},
        updatedAt: FieldValue.serverTimestamp(),
      };
      // New activity on an already-read row re-raises it; the badge must move
      // with the row or the inbox shows unread activity with a zero badge.
      // A replay from an actor already in the row is not new activity.
      if (data.read === true && !alreadyCounted) {
        patch.read = false;
        patch.clicked = false;
        patch.readAt = FieldValue.delete();
        bumpUnread(tx);
      }
      tx.update(notifRef, patch);
      return;
    }
    tx.set(notifRef, {
      id: notificationId,
      // The read/update rules authorize on the recipient field. Omitting it
      // made every server-written notification unreadable by its own owner.
      recipientId,
      userId: recipientId,
      type,
      // A client callable can supply these; bound them in the canonical writer
      // so no producer can write a multi-kilobyte inbox row.
      title: String(notificationDoc.title || 'Notification').slice(0, 200),
      message: String(notificationDoc.message || '').slice(0, 2000),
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
      // Aggregation bookkeeping. `createdAtMs` is the window anchor: the
      // `createdAt` sentinel has no `.toMillis()` inside this transaction.
      createdAtMs: Date.now(),
      actorCount: 1,
      actors: actor ? [actor] : [],
      lastActorId: actor?.id || null,
      lastActorName: actor?.name || null,
      lastActorAvatar: actor?.avatar || null,
    });
    bumpUnread(tx);
  });

  return notificationId;
}

/**
 * Stable push collapse key: one slot per (type, target). A second push for the
 * same conversation/post replaces the first on Android, APNs and Web Push
 * instead of stacking, which is what a chat or a viral post needs.
 *
 * @param {object} payload
 * @returns {string} <= 64 chars, `[A-Za-z0-9_-]` only
 */
function deriveCollapseKey(payload = {}) {
  const type = String(payload.type || payload.data?.type || 'general');
  const target = payload.targetId
    || payload.data?.targetId
    || payload.conversationId
    || payload.data?.conversationId
    || payload.postId
    || payload.data?.postId
    || '';
  const base = target ? `${type}_${target}` : type;
  return base.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

module.exports = {
  writeNotification,
  normalizeActionUrl,
  aggregateTarget,
  deriveCollapseKey,
  AGGREGATABLE_TYPES,
  AGGREGATION_WINDOW_MS,
  MAX_AGGREGATED_ACTORS,
  NOTIFICATION_SHARDS,
  shouldDeliver,
  isBlockedPair,
  isMutedPair,
  isDNDActive,
  DND_EXEMPT_TYPES,
  CATEGORY_PREF_MAP,
};
