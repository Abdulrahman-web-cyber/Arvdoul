// functions/notifications.js — notification delivery
//
// Multi-channel delivery with an idempotent deliveredAt check, invalid-token
// cleanup, timezone-aware DND using Intl, and a sharded push rate limiter.
// Unread counters are updated transactionally and clamped at zero. Also
// provides a bulk job processor (fan-out), an event-bus subscription for
// post.liked / user.followed, notification ranking (type weight + recency),
// a scheduled smart digest, and monetization notification types.
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { log } = require('./logger');
const admin = require('firebase-admin');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { checkRateLimit } = require('./rateLimit');
const { checkIsAdmin, getRuntimeConfig, getUserIdFromContext } = require('./auth');
const { writeAudit } = require('./admin');
const {
  writeNotification,
  normalizeActionUrl,
  CATEGORY_PREF_MAP,
  isDNDActive,
  deriveCollapseKey,
  AGGREGATABLE_TYPES,
} = require('./notificationWriter');
const { derivePushLink } = require('./pushLinks');
const { mapWithConcurrency } = require('./concurrency');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;
const Timestamp = admin.firestore.Timestamp;

// ----------------------------------------------------------------------
// LOGGING & HELPERS
// ----------------------------------------------------------------------

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) chunks.push(arr.slice(i, i + size));
  return chunks;
}

async function runTransactionWithRetry(updateFn, maxRetries = 5) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try { return await db.runTransaction(updateFn); }
    catch (err) {
      if (attempt === maxRetries) throw err;
      await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 200));
    }
  }
}

const NOTIFICATION_SHARDS = 10;

// Decrement ONE unread notification from the sharded counter.
//
// The shards are a SUM (the client adds every `{uid}_shard_{n}.count`), so a
// decrement must actually reduce that sum by one. The old code picked a RANDOM
// shard and wrote `Math.max(0, current - 1)`: when the random shard was already
// 0 the decrement was clamped to nothing, so every such decrement was lost and
// the badge drifted upward (it over-counted unread notifications for the life
// of the account). Pick a shard that actually holds a count instead, and
// decrement the real total when they are all empty (a drift correction, never a
// silent no-op).
/**
 * Read the shards and return the single shard write that decrements the sum by
 * one. The read happens before any write so it can be composed into the same
 * transaction as the notification update (a read after a write is rejected).
 */
async function planUnreadDecrement(t, userId) {
  const refs = [];
  for (let i = 0; i < NOTIFICATION_SHARDS; i++) {
    refs.push(db.collection('notification_counters').doc(`${userId}_shard_${i}`));
  }
  const snaps = await t.getAll(...refs);
  let total = 0;
  let idx = -1;
  snaps.forEach((s, i) => {
    const c = s.exists ? (s.data().count || 0) : 0;
    total += c;
    if (idx === -1 && c > 0) idx = i;
  });
  if (total <= 0) return null;
  if (idx === -1) idx = 0;
  return {
    ref: refs[idx],
    next: Math.max(0, (snaps[idx].data()?.count || 0) - 1),
  };
}

// ----------------------------------------------------------------------
// SHARDED PUSH RATE LIMITER (10 shards)
// ----------------------------------------------------------------------
const NUM_RATE_SHARDS = 10;
const MAX_PUSHES_PER_SECOND = 100;

async function checkGlobalPushRate(priority = 'normal') {
  if (priority === 'critical') return { allowed: true };
  const now = Date.now();
  const secondBucket = Math.floor(now / 1000);
  const shardId = Math.floor(Math.random() * NUM_RATE_SHARDS);
  const ref = db.collection('system_load_shards').doc(`push_rate_${secondBucket}_${shardId}`);
  try {
    await db.runTransaction(async (t) => {
      const snap = await t.get(ref);
      const current = snap.exists ? snap.data().count : 0;
      if (current >= MAX_PUSHES_PER_SECOND / NUM_RATE_SHARDS) {
        throw new Error('RATE_LIMITED');
      }
      t.set(ref, {
        count: (current + 1),
        updatedAt: FieldValue.serverTimestamp(),
        expireAt: new Date(now + 120000),
      }, { merge: true });
    });
    return { allowed: true };
  } catch (err) {
    if (err.message === 'RATE_LIMITED') return { allowed: false, retryAfter: 5000 };
    throw err;
  }
}

// ----------------------------------------------------------------------
// DND TIMEZONE UTILITY (same as client)
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
// CORE PUSH PROCESSING (idempotent, with deliveredAt check)
// ----------------------------------------------------------------------
const INVALID_TOKEN_CODES = new Set([
  'messaging/invalid-registration-token',
  'messaging/registration-token-not-registered',
  'messaging/invalid-argument',
]);

async function processPushTask(docRef, taskData, pushId) {
  const { userId, payload } = taskData;
  const MAX_RETRIES = 5;
  let retries = taskData.retries || 0;

  // Dead letter
  if (retries >= MAX_RETRIES) {
    await docRef.update({ status: 'dead_letter', reason: 'max_retries_exceeded', updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
    log('ERROR', `Push ${pushId} dead‑lettered`, { userId });
    return;
  }

  // Atomic lock
  let lockObtained = false;
  try {
    await runTransactionWithRetry(async (t) => {
      const freshDoc = await t.get(docRef);
      const freshData = freshDoc.data();
      if (!freshData || freshData.status !== 'pending') return;
      if (freshData.claimedAt) return;
      // Idempotency: if already delivered, skip
      if (freshData.deliveredAt) {
        t.update(docRef, { status: 'completed', updatedAt: FieldValue.serverTimestamp() });
        return;
      }
      t.update(docRef, {
        status: 'processing',
        claimedAt: FieldValue.serverTimestamp(),
        processingStartedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      lockObtained = true;
    });
  } catch (err) {
    log('ERROR', `Lock transaction failed for ${pushId}`, { error: err.message });
    throw err;
  }
  if (!lockObtained) return;

  // Rate limit
  const rateCheck = await checkGlobalPushRate(payload.priority);
  if (!rateCheck.allowed) {
    await docRef.update({
      status: 'pending',
      claimedAt: FieldValue.delete(),
      nextRetryAt: new Date(Date.now() + rateCheck.retryAfter + Math.random() * 2000),
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
    return;
  }

  try {
    // Bounded: a user has a handful of devices. An unbounded read of the
    // device subcollection is still a read of every token on every push.
    const tokensSnap = await db.collection('push_tokens').doc(userId).collection('devices').limit(50).get();
    if (tokensSnap.empty) {
      // A device can register moments after the event (first login, permission
      // grant, token refresh). Deleting the task made that push unrecoverable;
      // keep it pending for the sweeper until the retry budget is spent.
      await docRef.update({
        retries: FieldValue.increment(1),
        lastError: 'no_push_tokens',
        status: 'pending',
        claimedAt: FieldValue.delete(),
        nextRetryAt: new Date(Date.now() + 5 * 60 * 1000),
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
      return;
    }

    const tokens = [];
    tokensSnap.forEach(doc => tokens.push({ token: doc.data().token, deviceId: doc.id }));
    if (tokens.length === 0) {
      await docRef.update({
        retries: FieldValue.increment(1),
        lastError: 'no_push_tokens',
        status: 'pending',
        claimedAt: FieldValue.delete(),
        nextRetryAt: new Date(Date.now() + 5 * 60 * 1000),
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
      return;
    }

    const tokenChunks = chunkArray(tokens, 500);
    const invalidSet = new Set();
    let totalSuccess = 0;
    let fcmMessageId = null;

    for (const chunk of tokenChunks) {
      // Producers send the deep link either at the top level or nested in
      // `data` (messaging/comments/stories/monetization all nest it), and most
      // send no link at all but do send the target id. Deriving the link only
      // from `payload.clickAction` meant the tap opened /notifications instead
      // of the message/post it was about.
      const pushLink = derivePushLink(payload);

      // WhatsApp/Facebook behaviour: a burst of activity on the SAME target
      // replaces the previous push instead of stacking ten of them on the lock
      // screen. The key is per (type, target) and platform-safe (APNs allows 64
      // bytes, Web Push `Topic` allows 32).
      const collapseKey = deriveCollapseKey(payload);
      const message = {
        notification: {
          title: payload.title || 'New Notification',
          body: payload.body || payload.message || 'Open Arvdoul to see what happened.',
        },
        android: {
          collapseKey,
          priority: String(payload.priority || 'normal') === 'high' ? 'high' : 'normal',
        },
        apns: {
          headers: { 'apns-collapse-id': collapseKey },
          payload: { aps: { threadId: collapseKey } },
        },
        webpush: { headers: { Topic: collapseKey.slice(0, 32) } },
        data: {
          pushId: String(pushId || ''),
          notificationId: String(payload.notificationId || payload.data?.notificationId || ''),
          title: String(payload.title || 'New Notification'),
          body: String(payload.body || payload.message || 'Open Arvdoul to see what happened.'),
          type: String(payload.type || 'general'),
          targetId: payload.targetId ? String(payload.targetId) : '',
          conversationId: payload.conversationId ? String(payload.conversationId) : '',
          click_action: String(pushLink),
          url: String(pushLink),
          priority: String(payload.priority || 'normal'),
        },
        tokens: chunk.map(t => t.token),
      };
      // `fcmOptions.link` requires an absolute HTTPS URL. Our deep links are
      // same-origin paths, so sending one here made FCM reject the message;
      // the service worker reads `click_action`/`url` from `data` instead.
      if (/^https:\/\//i.test(pushLink)) {
        message.webpush.fcmOptions = { link: pushLink };
      }
      if (payload.imageUrl) message.notification.imageUrl = payload.imageUrl;
      const response = await admin.messaging().sendEachForMulticast(message);
      totalSuccess += response.successCount;
      if (response.responses[0]?.messageId) fcmMessageId = response.responses[0].messageId;
      response.responses.forEach((resp, idx) => {
        if (!resp.success && INVALID_TOKEN_CODES.has(resp.error?.code)) {
          invalidSet.add(chunk[idx].deviceId);
        }
      });
    }

    if (invalidSet.size > 0) {
      const batch = db.batch();
      invalidSet.forEach(deviceId => batch.delete(db.collection('push_tokens').doc(userId).collection('devices').doc(deviceId)));
      await batch.commit();
      log('INFO', `Cleaned up ${invalidSet.size} invalid tokens`, { userId });
    }

    if (totalSuccess > 0) {
      await docRef.update({
        status: 'completed',
        deliveredAt: FieldValue.serverTimestamp(),
        fcmMessageId,
        updatedAt: FieldValue.serverTimestamp(),
      }).catch(() => {});
      log('INFO', `Push ${pushId} delivered to ${totalSuccess} devices`, { userId });
    } else {
      throw new Error('All tokens failed');
    }
  } catch (error) {
    log('ERROR', `Push delivery failed for ${pushId}`, { error: error.message, userId });
    const delayMs = Math.min(30000 * Math.pow(2, retries), 600000) + Math.random() * 5000;
    const nextRetryAt = new Date(Date.now() + delayMs);
    await docRef.update({
      retries: FieldValue.increment(1),
      lastError: error.message,
      status: 'pending',
      claimedAt: FieldValue.delete(),
      nextRetryAt,
      updatedAt: FieldValue.serverTimestamp(),
    }).catch(() => {});
  }
}

// ======================================================================
// 1. sendPushNotification (onCreate)
// ======================================================================
exports.sendPushNotification = functions.firestore
  .document('push_queue/{pushId}')
  .onCreate(async (snap, context) => {
    const pushId = context.params.pushId;
    const data = snap.data();
    if (!data || !data.userId || !data.payload) {
      await snap.ref.delete();
      return;
    }
    await processPushTask(snap.ref, data, pushId);
  });

// ======================================================================
// 2. retryAndRecoverPushTasks (scheduled)
// ======================================================================
exports.retryAndRecoverPushTasks = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const NOW = new Date();
    const STUCK_TIMEOUT_MS = 10 * 60 * 1000;
    const stuckCutoff = new Date(NOW.getTime() - STUCK_TIMEOUT_MS);
    const BATCH_SIZE = 200;
    const MAX_CONCURRENT = 5;

    // Recover stuck processing tasks
    let lastDoc = null;
    let recovered = 0;
    while (true) {
      let query = db.collection('push_queue')
        .where('status', '==', 'processing')
        .where('processingStartedAt', '<', Timestamp.fromDate(stuckCutoff))
        .orderBy('processingStartedAt', 'asc')
        .limit(BATCH_SIZE);
      if (lastDoc) query = query.startAfter(lastDoc);
      const snapshot = await query.get();
      if (snapshot.empty) break;
      const tasks = [];
      snapshot.forEach(doc => tasks.push({ ref: doc.ref, data: doc.data(), id: doc.id }));
      for (let i = 0; i < tasks.length; i += MAX_CONCURRENT) {
        const chunk = tasks.slice(i, i + MAX_CONCURRENT);
        await Promise.all(chunk.map(async (task) => {
          // If already delivered, just mark completed
          if (task.data.deliveredAt) {
            await task.ref.update({ status: 'completed', updatedAt: FieldValue.serverTimestamp() });
            return;
          }
          await task.ref.update({
            status: 'pending',
            claimedAt: FieldValue.delete(),
            nextRetryAt: FieldValue.delete(),
            recoveryNote: 'Stuck processing – recovered',
            updatedAt: FieldValue.serverTimestamp(),
          });
          await processPushTask(task.ref, task.data, task.id);
          recovered++;
        }));
      }
      lastDoc = snapshot.docs[snapshot.docs.length - 1];
      if (snapshot.size < BATCH_SIZE) break;
    }

    // Process pending tasks with expired nextRetryAt
    lastDoc = null;
    let retried = 0;
    while (true) {
      let query = db.collection('push_queue')
        .where('status', '==', 'pending')
        .where('nextRetryAt', '<=', Timestamp.fromDate(NOW))
        .orderBy('nextRetryAt', 'asc')
        .limit(BATCH_SIZE);
      if (lastDoc) query = query.startAfter(lastDoc);
      const snapshot = await query.get();
      if (snapshot.empty) break;
      const tasks = [];
      snapshot.forEach(doc => tasks.push({ ref: doc.ref, data: doc.data(), id: doc.id }));
      for (let i = 0; i < tasks.length; i += MAX_CONCURRENT) {
        const chunk = tasks.slice(i, i + MAX_CONCURRENT);
        await Promise.all(chunk.map(async (task) => {
          await processPushTask(task.ref, task.data, task.id);
          retried++;
        }));
      }
      lastDoc = snapshot.docs[snapshot.docs.length - 1];
      if (snapshot.size < BATCH_SIZE) break;
    }

    if (recovered + retried > 0) log('INFO', 'Retry/recovery completed', { recovered, retried });
    return null;
  });

// ======================================================================
// 3. sendEmailNotification
// ======================================================================
// The transactional email callable lives in functions/index.js
// (`exports.sendEmailNotification`) and is admin-gated there. It is not
// duplicated here.

// ======================================================================
// 4. sendNotification (Callable) – main entry point for client
// ======================================================================
// Client-issuable notification types. The server previously accepted ANY
// `notificationData.type` from a signed-in caller, so a client could mint a
// `security_alert` / `system_alert` / `payment_received` / `withdrawal_approved`
// / `verification` / `level_up` / `coins_earned` notification — a trusted-
// looking system or financial record the recipient cannot distinguish from a
// real one. Those categories are server-only (written by the trusted function
// that actually performs the action).
//
// A client may raise the social types below toward *other* users, and only the
// self-only types (`welcome`, `system`) toward itself. Everything else is
// refused, so a caller can neither fabricate a trusted system/financial notice
// for someone else nor launder one into their own inbox.
const CLIENT_SOCIAL_NOTIFICATION_TYPES = new Set([
  'like',
  'comment',
  'reply',
  'mention',
  'share',
  'repost',
  'quote',
  'follow',
  'follow_request',
  'follow_accepted',
  'friend_request',
  'friend_accepted',
  'message',
  'group_message',
  'message_request',
  'group_join_request',
  'vibe_reaction',
  'vibe_reply',
  'vibe_share',
  'story_reply',
  'story_collaboration',
  // Royal broadcast is client-sent but the handler below verifies the sender
  // actually holds a royal title before delivery.
  'royal_announcement',
]);
const CLIENT_SELF_NOTIFICATION_TYPES = new Set(['welcome', 'system']);

exports.sendNotification = functions.https.onCall(callableOptions(), async (data, context) => {
  const senderId = getUserIdFromContext(context);
  const { notificationData } = data || {};
  if (!notificationData || typeof notificationData !== 'object') {
    throw new functions.https.HttpsError('invalid-argument', 'notificationData object required');
  }
  const recipientId = notificationData.recipientId;
  if (!recipientId || typeof recipientId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'recipientId required');
  }

  const type = notificationData.type;
  const isSelf = recipientId === senderId;
  const allowed = isSelf
    ? CLIENT_SELF_NOTIFICATION_TYPES.has(type)
    : CLIENT_SOCIAL_NOTIFICATION_TYPES.has(type);
  if (!allowed) {
    throw new functions.https.HttpsError(
      'permission-denied',
      `Notification type "${type || ''}" cannot be sent by a client`
    );
  }
  if (notificationData.metadata && typeof notificationData.metadata !== 'object') {
    throw new functions.https.HttpsError('invalid-argument', 'metadata must be an object');
  }
  if (notificationData.data && typeof notificationData.data !== 'object') {
    throw new functions.https.HttpsError('invalid-argument', 'data must be an object');
  }

  // SPAM HARDENING: per-sender rate limit.
  await checkRateLimit(senderId, 'sendNotification', 30, 60000);

  // A block is a mutual denial: a user who blocked (or was blocked by) the
  // sender must not receive notifications from them. Without this, a blocked
  // user could keep sending in-app notifications and push messages — the
  // block would hide their content but not their harassment channel.
  try {
    const [outgoingBlock, incomingBlock] = await Promise.all([
      db.collection('blocks').where('blockerId', '==', senderId).where('blockedId', '==', recipientId).limit(1).get(),
      db.collection('blocks').where('blockerId', '==', recipientId).where('blockedId', '==', senderId).limit(1).get(),
    ]);
    if (!outgoingBlock.empty || !incomingBlock.empty) {
      log('INFO', 'Notification suppressed by block', { senderId, recipientId });
      return { success: false, skipped: true, reason: 'blocked' };
    }
  } catch (err) {
    log('ERROR', 'Block check failed; withholding notification', { senderId, recipientId, error: err.message });
    throw new functions.https.HttpsError('unavailable', 'Unable to verify notification permissions');
  }

  // Recipient cap that does not depend on an inbox row existing. A recipient
  // with `inApp: false` has no `notifications/*` rows, so the query below
  // always counted zero and the sender could push them at the per-sender
  // rate-limit ceiling.
  await checkRateLimit(senderId, `notify_recipient_${recipientId}`, 20, 3600000);

  // Recipient cap: at most N notifications from the same sender per hour.
  try {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const recentCount = await db.collection('users').doc(recipientId).collection('notifications')
      .where('senderId', '==', senderId)
      .where('createdAt', '>=', hourAgo)
      .count()
      .get();
    if (recentCount.data().count >= 20) {
      throw new functions.https.HttpsError('resource-exhausted', 'Too many notifications to this recipient');
    }
  } catch (rateErr) {
    if (rateErr instanceof functions.https.HttpsError) throw rateErr;
    log('WARNING', 'Sender hourly notification cap check skipped', { senderId, recipientId, error: rateErr?.message });
  }

  // Get recipient preferences and apply DND / channel / category opt-outs
  const prefsSnap = await db.collection('user_settings').doc(recipientId).get();
  const prefs = prefsSnap.exists ? prefsSnap.data().notificationPreferences : null;
  if (prefs?.doNotDisturb?.enabled) {
    // A client-sent social notice may not buy its way past the recipient's
    // quiet hours by claiming `priority: 'high'`; DND applies to every
    // client-sendable type.
    if (isDNDActive(prefs.doNotDisturb)) {
      return { success: false, skipped: true, reason: 'DND active' };
    }
  }

  // Enforce granular notification category opt-outs (the map lives with the
  // writer so every producer and this callable share one definition).
  const prefKey = CATEGORY_PREF_MAP[type];
  if (prefs && prefKey && prefs[prefKey] === false) {
    return { success: false, skipped: true, reason: `category_${prefKey}_disabled` };
  }

  // Channel opt-outs (written by the Settings screen to `user_settings`).
  // A recipient who disabled both channels receives nothing; a disabled push
  // channel still records the in-app notification. Absent prefs keep the
  // previous behaviour (all channels on).
  const pushEnabled = prefs ? prefs.push !== false : true;
  const inAppEnabled = prefs ? prefs.inApp !== false : true;
  if (!pushEnabled && !inAppEnabled) {
    return { success: false, skipped: true, reason: 'all channels disabled' };
  }

  // Enrich with sender info and verify Royal standing when dispatching a royal_announcement
  const senderSnap = await db.collection('users').doc(senderId).get();
  const senderData = senderSnap.exists ? senderSnap.data() : {};
  if (type === 'royal_announcement') {
    const ROYAL_IDS = new Set(['king', 'queen', 'duke', 'royal', 'sovereign']);
    const activeId = typeof senderData.activeTitle === 'object' && senderData.activeTitle !== null
      ? String(senderData.activeTitle.id || '').toLowerCase()
      : String(senderData.activeTitle || '').toLowerCase();
    const titleIds = Array.isArray(senderData.titles)
      ? senderData.titles.map((t) => (typeof t === 'object' && t !== null ? String(t.id || t.titleId || '') : String(t || '')).toLowerCase())
      : [];
    const roleIds = Array.isArray(senderData.roles) ? senderData.roles.map((r) => String(r).toLowerCase()) : [];
    const verifiedRoyal = ROYAL_IDS.has(activeId) || titleIds.some((t) => ROYAL_IDS.has(t)) || roleIds.some((r) => ROYAL_IDS.has(r));
    if (!verifiedRoyal) {
      throw new functions.https.HttpsError('permission-denied', 'Royal Family standing is required to broadcast royal announcements.');
    }
  }

  const senderName = senderSnap.exists
    ? (
        (senderData.displayName && senderData.displayName !== 'User' ? senderData.displayName : null)
        || senderData.username
        || senderSnap.id
      )
    : `user ${String(senderId).slice(0, 6)}`;
  const DEFAULT_TYPE_MESSAGES = {
    like: `${senderName} liked your post`,
    comment: `${senderName} commented on your post`,
    reply: `${senderName} replied to your comment`,
    mention: `${senderName} mentioned you`,
    channel_mention: `${senderName} mentioned you in a channel`,
    share: `${senderName} shared your post`,
    repost: `${senderName} reposted your post`,
    quote: `${senderName} quoted your post`,
    follow: `${senderName} started following you`,
    follow_request: `${senderName} requested to follow you`,
    follow_accepted: `${senderName} accepted your follow request`,
    friend_request: `${senderName} sent you a friend request`,
    friend_accepted: `${senderName} accepted your friend request`,
    message: `${senderName} sent you a message`,
    group_message: `${senderName} sent a group message`,
    message_request: `${senderName} sent you a message request`,
  };
  const trimmedMsg = typeof notificationData.message === 'string' ? notificationData.message.trim() : '';
  const rawMessage = trimmedMsg
    || DEFAULT_TYPE_MESSAGES[type]
    || (senderSnap.exists ? `${senderName} sent you a notification` : 'You have a new notification');
  // `data` (the shape callers like eventService send) and `metadata` (the shape
  // the inbox reads) are both accepted, merged into the single stored map.
  const metadata = { ...(notificationData.data || {}), ...(notificationData.metadata || {}) };
  const conversationId = metadata.conversationId || null;
  const isMessageType = type === 'message' || type === 'group_message';

  // A message notification must be about a conversation both parties are in.
  // Without this a client could raise a `message` notice for any recipient with
  // an arbitrary `conversationId`, which then tapped through to a dead thread.
  if (isMessageType) {
    if (!conversationId || typeof conversationId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'conversationId is required for message notifications.');
    }
    const convSnap = await db.collection('conversations').doc(conversationId).get();
    const participants = convSnap.exists && Array.isArray(convSnap.data().participants)
      ? convSnap.data().participants
      : [];
    if (!convSnap.exists || !participants.includes(senderId) || !participants.includes(recipientId)) {
      throw new functions.https.HttpsError('permission-denied', 'Sender and recipient must be participants of the conversation.');
    }
    // The message must exist and belong to the sender. Otherwise a participant
    // could raise an arbitrary "Message from …" notice without sending one.
    const messageId = metadata.messageId;
    if (typeof messageId !== 'string' || !messageId || messageId.includes('/')) {
      throw new functions.https.HttpsError('invalid-argument', 'messageId is required for message notifications.');
    }
    const messageSnap = await db.collection('conversations').doc(conversationId)
      .collection('messages').doc(messageId).get();
    if (!messageSnap.exists || messageSnap.data()?.senderId !== senderId) {
      throw new functions.https.HttpsError('permission-denied', 'The message does not belong to the sender.');
    }
  }
  // Legacy profiles wrote `hidePreview`; new Settings write `messagePreview`.
  const messagePreview = prefs?.messagePreview !== false && prefs?.hidePreview !== true;
  const pushBody = isMessageType && !messagePreview ? 'Sent you a new message' : rawMessage;
  const inferredRoute = (() => {
    if (type === 'friend_request') return '/notifications?tab=network';
    if (type === 'follow_request') return '/notifications?tab=network&networkTab=follow_requests';
    if (type === 'follow' || type === 'follow_accepted' || type === 'friend_accepted') return `/profile/${senderId}`;
    if (type === 'message_request') return '/messages?tab=requests';
    return derivePushLink({ type, conversationId, data: metadata }) || null;
  })();
  // In-app routing target: same-origin absolute path only. A client cannot use
  // this to hand a recipient an external/scheme URL.
  const actionUrl = normalizeActionUrl(notificationData.actionUrl || metadata.actionUrl || null) || normalizeActionUrl(inferredRoute);
  const clickAction = isMessageType && conversationId
    ? (metadata.kind === 'message_request' ? '/messages?tab=requests' : `/messages/${conversationId}`)
    : (normalizeActionUrl(metadata.clickAction) || actionUrl);
  const message = isMessageType && !messagePreview ? pushBody : rawMessage;
  const payload = {
    title: (typeof notificationData.title === 'string' && notificationData.title.trim()) || 'New Notification',
    body: pushBody,
    type: notificationData.type || 'general',
    targetId: metadata.postId || metadata.videoId || conversationId || null,
    conversationId: conversationId || null,
    clickAction: clickAction || null,
    // A client may raise a normal/high notice but never `critical`: that
    // priority bypasses the global push-rate limiter.
    priority: notificationData.priority === 'high' ? 'high' : 'normal',
    data: Object.fromEntries(
      Object.entries(metadata).filter(([, v]) => v !== undefined)
    ),
  };

  // A replayed call (server committed, response lost, client re-queued it) must
  // not push twice or create a second inbox row: the id is derived from the
  // event, and an existing row short-circuits before the push is queued.
  const dedupeTarget = metadata.messageId || metadata.commentId || metadata.requestNonce
    || metadata.postId || conversationId || metadata.eventId || metadata.requestId || null;
  const deterministicId = dedupeTarget
    ? crypto.createHash('sha256').update(`${senderId}:${recipientId}:${type}:${dedupeTarget}`).digest('hex').slice(0, 32)
    : null;
  // Social activity aggregates on `(type, target)` in the writer. Passing a
  // per-sender explicit id disabled that path, so every like/follow was its own
  // inbox row. Only non-aggregatable types get the event id.
  const isAggregatable = Boolean(dedupeTarget) && AGGREGATABLE_TYPES.has(type);
  const eventId = isAggregatable ? null : deterministicId;
  // The dedupe probe must run even for a push-only recipient: gating it on
  // `inAppEnabled` meant a user with `prefs.inApp === false` got a fresh push
  // for every replayed call, because the row it checks never exists for them.
  if (eventId) {
    const existing = await db.collection('users').doc(recipientId)
      .collection('notifications').doc(eventId).get();
    if (existing.exists) {
      return { success: true, duplicate: true, notificationId: eventId, pushEnabled, inAppEnabled };
    }
  }

  // Deterministic push id where the event allows it: a replay overwrites the
  // queued task instead of adding a second one.
  const pushId = deterministicId ? `push_${deterministicId}` : uuidv4();
  // Deferred: the inbox write decides whether this notification is delivered at
  // all (DND, category opt-out). Enqueueing first sent a push for a record that
  // was then never written, and the callable still reported success.
  const enqueuePushTask = async (resolvedNotificationId = null) => {
    if (!pushEnabled) return;
    // `set` overwrote a completed task with the same deterministic id, so a
    // replayed call re-sent a push that had already been delivered. Create
    // only when the task does not exist yet.
    const queuePayload = resolvedNotificationId
      ? { ...payload, notificationId: resolvedNotificationId }
      : payload;
    try {
      await db.collection('push_queue').doc(pushId).create({
        userId: recipientId,
        payload: queuePayload,
        status: 'pending',
        retries: 0,
        nextRetryAt: new Date(),
        expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (err) {
      if (err?.code !== 6) { // 6 = ALREADY_EXISTS
        // The inbox record is already committed; a push-queue failure must not
        // turn a successful notification into a client-visible error.
        log('WARNING', 'Push task enqueue failed', { pushId, recipientId, error: err?.message });
      }
    }
  };

  const senderAvatar = senderSnap.exists ? (senderData.photoURL || senderData.avatar || null) : null;
  const senderUsername = senderSnap.exists ? (senderData.username || null) : null;
  const senderVerified = Boolean(senderSnap.exists && senderData.isVerified);

  // Store in‑app notification (only when the in-app channel is on)
  if (inAppEnabled) {
    // Canonical writer keeps the record and the unread shard in step.
    const notificationId = await writeNotification(recipientId, {
      id: eventId || undefined,
      type: notificationData.type,
      title: notificationData.title,
      message,
      senderId,
      senderName,
      senderUsername,
      senderAvatar,
      senderVerified,
      metadata,
      actionUrl,
    });

    if (notificationId) await enqueuePushTask(notificationId);

    log('INFO', 'Notification created', { pushId, notificationId, recipientId, type: notificationData.type, pushEnabled, inAppEnabled });
    return { success: true, pushId, notificationId, pushEnabled, inAppEnabled };
  }

  await enqueuePushTask(null);
  log('INFO', 'Notification created', { pushId, recipientId, type: notificationData.type, pushEnabled, inAppEnabled });
  return { success: true, pushId, notificationId: null, pushEnabled, inAppEnabled };
});

// ======================================================================
// 5. markNotificationRead (Callable)
// ======================================================================
exports.markNotificationRead = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const notificationId = typeof data?.notificationId === 'string' ? data.notificationId.trim() : '';
  if (!notificationId) {
    throw new functions.https.HttpsError('invalid-argument', 'notificationId is required.');
  }
  const notifRef = db.collection('users').doc(userId).collection('notifications').doc(notificationId);
  // Record + unread counter in one transaction: the old `update()` followed by
  // a separate shard transaction could mark the row read and then fail the
  // decrement, leaving the badge permanently one too high.
  return runTransactionWithRetry(async (t) => {
    const snap = await t.get(notifRef);
    if (!snap.exists) return { success: false };
    if (snap.data().read) return { success: true, alreadyRead: true };
    const plan = await planUnreadDecrement(t, userId);
    t.update(notifRef, { read: true, readAt: FieldValue.serverTimestamp() });
    if (plan) t.set(plan.ref, { count: plan.next }, { merge: true });
    return { success: true };
  });
});

// ======================================================================
// 6. markAllNotificationsRead (Callable)
// ======================================================================
exports.markAllNotificationsRead = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const notifsRef = db.collection('users').doc(userId).collection('notifications');

  // Mark unread notifications in bounded batches until none remain. A single
  // 500-doc batch that then zeroed every shard counter fabricated "0 unread":
  // notifications beyond the first 500 stayed unread (the list still showed
  // them) while the badge claimed the inbox was empty.
  const PAGE = 500;
  const MAX_BATCHES = 20;
  let marked = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const snapshot = await notifsRef.where('read', '==', false).limit(PAGE).get();
    if (snapshot.empty) break;
    const batch = db.batch();
    snapshot.forEach(doc => batch.update(doc.ref, { read: true, readAt: FieldValue.serverTimestamp() }));
    await batch.commit();
    marked += snapshot.size;
    if (snapshot.size < PAGE) break;
  }

  // The shard counters are a sum, so write the REAL remaining unread total
  // rather than an unconditional 0: only when every unread notification was
  // marked is that total 0. A backlog larger than the batch ceiling is left
  // honestly counted, never reported as empty.
  const remainingSnap = await notifsRef.where('read', '==', false).count().get();
  const remaining = remainingSnap.data().count;

  // Remove exactly what was marked, from the shards that hold it, inside one
  // transaction. Writing absolute values let an increment that landed between the
  // recount and the write be silently dropped (badge under-reports new mail).
  const shardCount = 10;
  const shardRefs = [];
  for (let i = 0; i < shardCount; i++) {
    shardRefs.push(db.collection('notification_counters').doc(`${userId}_shard_${i}`));
  }
  await runTransactionWithRetry(async (t) => {
    const snaps = await t.getAll(...shardRefs);
    let toRemove = marked;
    snaps.forEach((snap, i) => {
      if (toRemove <= 0) return;
      const current = snap.exists ? (snap.data().count || 0) : 0;
      if (current <= 0) return;
      const take = Math.min(current, toRemove);
      t.set(shardRefs[i], { count: current - take }, { merge: true });
      toRemove -= take;
    });
  });
  return { success: true, markedCount: marked, remaining };
});

// ======================================================================
// 7. deleteNotification (Callable)
// ======================================================================
exports.deleteNotification = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const notificationId = typeof data?.notificationId === 'string' ? data.notificationId.trim() : '';
  if (!notificationId) {
    throw new functions.https.HttpsError('invalid-argument', 'notificationId is required.');
  }
  const notifRef = db.collection('users').doc(userId).collection('notifications').doc(notificationId);
  return runTransactionWithRetry(async (t) => {
    const snap = await t.get(notifRef);
    if (!snap.exists) return { success: false };
    const wasUnread = !snap.data().read;
    const plan = wasUnread ? await planUnreadDecrement(t, userId) : null;
    t.delete(notifRef);
    if (plan) t.set(plan.ref, { count: plan.next }, { merge: true });
    return { success: true };
  });
});

// ======================================================================
// 8. getUserNotifications (Callable) – paginated, ranked
// ======================================================================
exports.getUserNotifications = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const rawLimit = data?.options?.limit ?? 20;
  const limit = Math.min(Math.max(1, Number(rawLimit) || 20), 100);
  const cursor = typeof data?.options?.cursor === 'string' ? data.options.cursor.trim() : null;
  const notifsRef = db.collection('users').doc(userId).collection('notifications');
  let q = notifsRef.orderBy('createdAt', 'desc').limit(limit);
  if (cursor) {
    const cursorDoc = await db.collection('users').doc(userId).collection('notifications').doc(cursor).get();
    if (!cursorDoc.exists) {
      // The anchor was deleted or pruned. Restarting from the top replays
      // already-seen notifications; report the cursor as exhausted instead.
      return { success: true, notifications: [], nextCursor: null, hasMore: false, cursorExpired: true };
    }
    q = q.startAfter(cursorDoc);
  }
  const snapshot = await q.get();
  const notifications = snapshot.docs.map(doc => {
    const d = doc.data();
    const createdAtIso = d.createdAt?.toDate ? d.createdAt.toDate().toISOString() : (d.createdAt || null);
    const createdAtMs = createdAtIso ? new Date(createdAtIso).getTime() : 0;
    return {
      id: doc.id,
      ...d,
      createdAt: createdAtIso,
      _createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
    };
  });
  // Rank combining type weight + recency decay (newer notifications stay first,
  // while high-priority alerts get a gentle boost within the same window).
  const weights = { message: 100, mention: 90, comment: 80, reply: 80, follow: 70, gift: 65, gift_received: 65, coin: 60, like: 50, share: 40, system: 30 };
  const ranked = notifications.map(n => {
    const baseWeight = weights[n.type] || 30;
    const ageHours = n._createdAtMs ? Math.max(0, (Date.now() - n._createdAtMs) / 3600000) : 999;
    const recencyScore = Math.max(0, 1000 - ageHours * 10);
    return { ...n, _score: baseWeight + recencyScore };
  });
  ranked.sort((a, b) => (b._createdAtMs - a._createdAtMs) || (b._score - a._score));
  const lastDoc = snapshot.docs[snapshot.docs.length - 1];
  const nextCursor = lastDoc ? lastDoc.id : null;
  return { success: true, notifications: ranked, nextCursor, hasMore: snapshot.size === limit };
});

// ======================================================================
// 9. getNotificationStats (Callable)
// ======================================================================
exports.getNotificationStats = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const shardCount = 10;
  const shardRefs = [];
  for (let i = 0; i < shardCount; i++) {
    shardRefs.push(db.collection('notification_counters').doc(`${userId}_shard_${i}`));
  }
  const [shardSnaps, totalSnap, unreadSnap] = await Promise.all([
    db.getAll(...shardRefs),
    db.collection('users').doc(userId).collection('notifications').count().get(),
    db.collection('users').doc(userId).collection('notifications')
      .where('read', '==', false).count().get(),
  ]);
  let unread = 0;
  shardSnaps.forEach((snap) => {
    if (snap.exists) unread += Number(snap.data()?.count || 0);
  });
  const total = totalSnap.data().count;
  const actualUnread = unreadSnap.data().count;
  // The counter is a cache of the inbox, not a second source of truth. A lost
  // decrement (or a legacy write that skipped the shard) must be repaired from
  // the actual unread rows, in either direction — clamping at `total` hid an
  // over-count forever, and a lost increment was never noticed.
  if (unread !== actualUnread) {
    // Repair with a relative delta inside a transaction. An absolute `count`
    // write (and zeroing every other shard) clobbered an increment that landed
    // between the read and the commit. Negative deltas are taken from shards
    // that actually hold count, so a repair can never leave a negative shard.
    const delta = actualUnread - unread;
    await runTransactionWithRetry(async (t) => {
      const snaps = await t.getAll(...shardRefs);
      let remaining = Math.abs(delta);
      for (let i = 0; i < snaps.length && remaining > 0; i += 1) {
        const current = snaps[i].exists ? (snaps[i].data().count || 0) : 0;
        const change = delta > 0 ? remaining : Math.min(current, remaining);
        if (change <= 0) continue;
        t.set(shardRefs[i], {
          count: delta > 0 ? current + change : current - change,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        remaining -= change;
      }
    });
    unread = actualUnread;
  }
  unread = Math.max(0, unread);
  const read = Math.max(0, total - unread);
  return { success: true, stats: { total, read, unread, openRate: total ? (read / total) : 0 } };
});

// ======================================================================
// 10. createBulkNotificationJob (Callable) – fan‑out to many users
// ======================================================================
exports.createBulkNotificationJob = functions.https.onCall(callableOptions(), async (data, context) => {
  // Only admins can call this; the verified gate applies before the grant check.
  const callerUid = getUserIdFromContext(context);
  if (!(await checkIsAdmin(context))) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
  const { audience, template, filters } = data;
  const jobId = uuidv4();
  await db.collection('bulk_notification_jobs').doc(jobId).set({
    status: 'pending',
    audience,
    template,
    filters,
    createdAt: FieldValue.serverTimestamp(),
    totalTargets: 0,
    processed: 0,
  });
  // Fire a worker (Cloud Function or Cloud Task) to process in background
  // For simplicity, we'll just log and return; actual fan‑out should be done in a separate triggered function.
  log('INFO', 'Bulk notification job created', { jobId });
  // Broadcasting to an audience is a high-reach admin action: audit it.
  await writeAudit(callerUid, 'create_bulk_notification_job', jobId, {
    audience,
    template: typeof template === 'string' ? template.slice(0, 120) : undefined,
  }, 'notification');
  return { success: true, jobId };
});

// ======================================================================
// 11. processBulkNotifications (paged worker)
// ======================================================================
// Real fan-out: the audience is resolved server-side, bounded per run, and
// each recipient is written through the same preference/DND gate as an
// interactive notification. A cursor is persisted on the job so every account
// is reached across invocations instead of the first 400 being marked
// "completed" and the rest silently skipped.
const BULK_BATCH_SIZE = 400;
const BULK_CLAIM_TIMEOUT_MS = 10 * 60 * 1000;

async function resolveBulkAudience(job) {
  const { audience, filters, cursor } = job || {};
  if (audience === 'all_users' || !audience) {
    let q = db.collection('users').select().limit(BULK_BATCH_SIZE);
    if (cursor) q = q.startAfter(db.collection('users').doc(cursor));
    const snap = await q.get();
    return {
      recipients: snap.docs.map((d) => d.id),
      nextCursor: snap.size === BULK_BATCH_SIZE ? snap.docs[snap.docs.length - 1].id : null,
    };
  }
  if (audience === 'followers') {
    const creatorId = filters?.creatorId;
    if (!creatorId) return { recipients: [], nextCursor: null };
    let q = db.collection('follows')
      .where('followingId', '==', creatorId)
      .select()
      .limit(BULK_BATCH_SIZE);
    if (cursor) q = q.startAfter(db.collection('follows').doc(cursor));
    const snap = await q.get();
    return {
      recipients: snap.docs.map((d) => d.data().followerId).filter(Boolean),
      nextCursor: snap.size === BULK_BATCH_SIZE ? snap.docs[snap.docs.length - 1].id : null,
    };
  }
  return { recipients: [], nextCursor: null };
}

async function claimBulkJob(jobRef) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(jobRef);
    if (!snap.exists) return null;
    const job = snap.data();
    if (job.status === 'completed') return null;
    const processingAt = job.processingAt?.toDate?.();
    if (
      job.status === 'processing'
      && processingAt
      && Date.now() - processingAt.getTime() < BULK_CLAIM_TIMEOUT_MS
    ) {
      return null;
    }
    tx.update(jobRef, { status: 'processing', processingAt: FieldValue.serverTimestamp() });
    return job;
  });
}

async function processBulkJob(jobRef) {
  const job = await claimBulkJob(jobRef);
  if (!job) return { processed: 0, hasMore: false };

  try {
    const { recipients: rawRecipients, nextCursor } = await resolveBulkAudience(job);
    const recipients = [...new Set(rawRecipients)];
    const template = job.template || {};
    let delivered = 0;

    // One batched preference read per chunk of recipients. The loop used to
    // issue a `get` per recipient before writing anything, so a 500-recipient
    // announcement spent 500 sequential reads before the first delivery.
    const prefsByRecipient = new Map();
    for (let i = 0; i < recipients.length; i += 300) {
      const chunk = recipients.slice(i, i + 300);
      try {
        const snaps = await db.getAll(...chunk.map((id) => db.collection('user_settings').doc(id)));
        snaps.forEach((snap) => {
          if (snap?.exists) prefsByRecipient.set(snap.id, snap.data()?.notificationPreferences || null);
        });
      } catch (err) {
        log('WARNING', 'bulk notification preference batch read failed', { error: err.message });
      }
    }

    for (const recipientId of recipients) {
      const prefs = prefsByRecipient.get(recipientId) || null;
      // This job writes only the in-app record; the in-app opt-out must stop it
      // on its own (requiring push to be off too let a user who disabled the
      // inbox still receive the announcement there).
      if (prefs?.inApp === false) continue;
      const notificationId = uuidv4();
      // Route through the canonical writer so the unread shard is bumped too;
      // a direct `set()` here left every bulk notification counted as read
      // (the Alerts badge never moved) even though `read: false`.
      const writtenId = await writeNotification(recipientId, {
        id: notificationId,
        type: template.type || 'system',
        title: template.title || 'Announcement',
        message: template.message || '',
        actionUrl: template.actionUrl || template.metadata?.actionUrl || '/notifications',
        metadata: template.metadata || {},
      });
      if (writtenId) delivered++;
    }

    await jobRef.update({
      status: nextCursor ? 'pending' : 'completed',
      cursor: nextCursor,
      totalTargets: FieldValue.increment(recipients.length),
      processed: FieldValue.increment(delivered),
      lastError: FieldValue.delete(),
      ...(nextCursor ? {} : { completedAt: FieldValue.serverTimestamp() }),
    });
    log('INFO', 'Bulk notification page processed', {
      jobId: jobRef.id,
      recipients: recipients.length,
      delivered,
      hasMore: Boolean(nextCursor),
    });
    return { processed: recipients.length, hasMore: Boolean(nextCursor) };
  } catch (err) {
    await jobRef.update({
      status: 'pending',
      lastError: String(err?.message || err).slice(0, 300),
      nextRetryAt: new Date(Date.now() + 5 * 60 * 1000),
    }).catch((updateErr) => log('ERROR', 'bulk job retry state write failed', { error: updateErr.message }));
    log('ERROR', 'Bulk notification page failed', { jobId: jobRef.id, error: err.message });
    return { processed: 0, hasMore: true };
  }
}

exports.processBulkNotifications = functions.firestore
  .document('bulk_notification_jobs/{jobId}')
  .onCreate(async (snap) => {
    await processBulkJob(snap.ref);
  });

exports.drainBulkNotificationJobs = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const snap = await db.collection('bulk_notification_jobs')
      .where('status', '==', 'pending')
      .limit(10)
      .get();
    for (const doc of snap.docs) {
      const job = doc.data();
      const nextRetryAt = job.nextRetryAt?.toDate?.();
      if (nextRetryAt && nextRetryAt.getTime() > Date.now()) continue;
      await processBulkJob(doc.ref);
    }
    return null;
  });

// ======================================================================
// 12. Scheduled Digest (every 6 hours)
// ======================================================================
// Delivers the digest through the channels the recipient opted into:
// `prefs.inApp !== false` writes the in-app digest record; `prefs.email !==
// false` emails it. The email toggle was previously written by the Settings
// screen but read nowhere — this is the server-initiated email path that
// makes it real. Email is honest: with no SendGrid key it reports
// 'unconfigured' rather than pretending to send.
async function sendDigestEmail(to, subject, html) {
  const sendgridKey = getRuntimeConfig('SENDGRID_API_KEY', 'sendgrid.key');
  if (!sendgridKey) return { success: false, status: 'unconfigured' };
  try {
    const sgMail = require('@sendgrid/mail');
    sgMail.setApiKey(sendgridKey);
    const fromEmail = getRuntimeConfig('SENDGRID_FROM_EMAIL', 'sendgrid.from', 'no-reply@arvdoul.com');
    await sgMail.send({ to, from: fromEmail, subject, html });
    return { success: true, status: 'sent' };
  } catch (err) {
    log('ERROR', 'Digest email failed', { error: err.message });
    return { success: false, status: 'error' };
  }
}

async function resolveDigestEmails(userIds) {
  const emails = new Map();
  const ids = [...new Set(userIds.filter(Boolean))];
  const chunks = [];
  for (let i = 0; i < ids.length; i += 300) chunks.push(ids.slice(i, i + 300));

  for (const chunk of chunks) {
    try {
      const privateSnaps = await db.getAll(...chunk.map((id) => db.doc(`users_private/${id}`)));
      privateSnaps.forEach((snap) => {
        const email = snap.exists ? snap.data()?.email : null;
        if (email) emails.set(snap.id, email);
      });
    } catch (err) {
      log('WARNING', 'digest private email batch read failed', { error: err.message });
    }
  }

  const missing = ids.filter((id) => !emails.has(id));
  for (let i = 0; i < missing.length; i += 300) {
    const chunk = missing.slice(i, i + 300);
    try {
      const userSnaps = await db.getAll(...chunk.map((id) => db.doc(`users/${id}`)));
      userSnaps.forEach((snap) => {
        const email = snap.exists ? snap.data()?.email : null;
        if (email) emails.set(snap.id, email);
      });
    } catch (err) {
      log('WARNING', 'digest legacy email batch read failed', { error: err.message });
    }
  }

  return emails;
}

exports.generateNotificationDigest = functions.pubsub
  .schedule('every 6 hours')
  .onRun(async () => {
    // Walk EVERY user with a `__name__` cursor. The previous single
    // `.limit(1000)` read only ever digested the first 1000 accounts, so every
    // user beyond that never received a digest at all.
    const PAGE = 500;
    let cursor = null;
    let processed = 0;
    for (;;) {
      let usersQuery = db.collection('users').select().orderBy('__name__').limit(PAGE);
      if (cursor) usersQuery = usersQuery.startAfter(cursor);
      const usersSnap = await usersQuery.get();
      if (usersSnap.empty) break;

      // One batched preference read per page. The per-user `get` turned a
      // 500-user page into 500 sequential reads before any digest was written.
      const prefsByUser = new Map();
      for (let i = 0; i < usersSnap.docs.length; i += 300) {
        const chunk = usersSnap.docs.slice(i, i + 300);
        try {
          const prefsSnaps = await db.getAll(
            ...chunk.map((userDoc) => db.collection('user_settings').doc(userDoc.id))
          );
          prefsSnaps.forEach((snap) => {
            if (snap?.exists) prefsByUser.set(snap.id, snap.data()?.notificationPreferences || null);
          });
        } catch (err) {
          log('WARNING', 'digest preference batch read failed', { error: err.message });
        }
      }

      const emailTargets = [];
      const cutoff = Timestamp.fromDate(new Date(Date.now() - 6 * 60 * 60 * 1000));
      // One notification query per user is unavoidable without a fan-out index,
      // but running them serially made a page of 500 users take minutes and
      // time the job out. Bounded concurrency keeps the page within budget.
      await mapWithConcurrency(usersSnap.docs, 20, async (userDoc) => {
        const userId = userDoc.id;
        const prefs = prefsByUser.get(userId) || null;
        // Opt-out, matching the client default (`digestEnabled: true`). Requiring
        // an explicit `true` here meant the digest never ran: the Settings screen
        // never writes the flag, so every user was silently skipped.
        if (prefs?.digestEnabled === false) return;
        const notifsRef = db.collection('users').doc(userId).collection('notifications');
        const q = notifsRef
          .where('createdAt', '>=', cutoff)
          .orderBy('createdAt', 'desc')
          .limit(20)
          .select('type', 'createdAt');
        const snap = await q.get();
        if (snap.empty) return;
        const byType = {};
        snap.forEach(doc => {
          const type = doc.data().type;
          // The digest itself lands in this same collection and window, so
          // counting it made every digest report "1 digests" and minted a new
          // unread every 6 hours for users who never opened the inbox.
          if (type === 'digest') return;
          byType[type] = (byType[type] || 0) + 1;
        });
        if (Object.keys(byType).length === 0) return;
        const digestMessage = Object.entries(byType).map(([t, c]) => `${c} ${t}s`).join(', ');
        // In-app digest record (respects the in-app opt-out). Routed through the
        // canonical writer so it bumps the unread shard; the previous direct
        // `set()` left the digest uncounted in the Alerts badge.
        if (prefs?.inApp !== false) {
          await writeNotification(userId, {
            type: 'digest',
            title: 'Your digest',
            message: `You have ${digestMessage}`,
            actionUrl: '/notifications',
          });
        }
        // Email delivery (respects the email opt-out). The address is resolved
        // for the whole page below, not with one `users_private` read per user.
        if (!prefs || prefs.email !== false) {
          emailTargets.push({ userId, digestMessage });
        }
        processed += 1;
      });

      if (emailTargets.length > 0) {
        const emails = await resolveDigestEmails(emailTargets.map((target) => target.userId));
        await mapWithConcurrency(emailTargets, 8, async (target) => {
          const to = emails.get(target.userId);
          if (!to) return;
          await sendDigestEmail(to, 'Your Arvdoul digest', `<p>You have ${target.digestMessage}.</p>`);
        });
      }

      cursor = usersSnap.docs[usersSnap.docs.length - 1];
      if (usersSnap.size < PAGE) break;
    }
    log('INFO', 'Notification digest completed', { processed });
    return null;
  });

// ======================================================================
// 13. Dead‑letter recovery admin function (HTTP)
// ======================================================================
exports.retryDeadLetters = functions.https.onRequest(async (req, res) => {
  const authHeader = req.headers.authorization;
  // Fail-closed: the admin secret MUST be configured. The previous
  // `|| 'super-secret'` fallback meant anyone who read the source could
  // trigger dead-letter recovery.
  const expectedSecret = getRuntimeConfig('ADMIN_WITHDRAWAL_SECRET', 'admin.withdrawal_secret');
  if (!expectedSecret || !authHeader || authHeader !== `Bearer ${expectedSecret}`) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const deadSnap = await db.collection('push_queue').where('status', '==', 'dead_letter').limit(100).get();
  const batch = db.batch();
  deadSnap.forEach(doc => {
    batch.update(doc.ref, {
      status: 'pending',
      retries: 0,
      claimedAt: FieldValue.delete(),
      nextRetryAt: FieldValue.delete(),
      recoveryNote: 'Manual retry',
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  await batch.commit();
  res.json({ success: true, recovered: deadSnap.size });
});

// ==================== REQUIRED FIRESTORE INDEXES ====================
/*
  1. users/{userId}/notifications: createdAt DESC
  2. push_queue: status ASC, processingStartedAt ASC
  3. push_queue: status ASC, nextRetryAt ASC
  4. notification_counters: document ID only
  5. bulk_notification_jobs: status ASC
  TTL policies: push_queue (24h), notification_dedupe (1m), system_load_shards (2m)
*/