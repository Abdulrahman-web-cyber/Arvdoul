// functions/messaging.js — messaging callables and triggers
//
// Scheduled dispatch runs exactly-once. Includes privacy-aware push, hybrid
// Algolia + Firestore search, and rate limiting.

const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { log, logger } = require('./logger');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;
const Timestamp = admin.firestore.Timestamp;

// Safe Algolia import – optional
let algoliaSearchLib = null;
try {
  algoliaSearchLib = require('algoliasearch');
} catch (e) {
  logger.warn('algoliasearch package not installed; search will fall back to Firestore');
}

const { getRuntimeConfig, assertAdmin, getUserIdFromContext } = require('./auth');
const ALGOLIA_APP_ID = getRuntimeConfig('ALGOLIA_APP_ID', 'algolia.app_id');
const ALGOLIA_ADMIN_KEY = getRuntimeConfig('ALGOLIA_ADMIN_KEY', 'algolia.admin_key');
const ALGOLIA_MESSAGES_INDEX = getRuntimeConfig('ALGOLIA_MESSAGES_INDEX', 'algolia.messages_index', 'messages');
const USE_ALGOLIA = !!(ALGOLIA_APP_ID && ALGOLIA_ADMIN_KEY && algoliaSearchLib);

let algoliaIndex = null;
if (USE_ALGOLIA) {
  const algoliaFactory = algoliaSearchLib.default || algoliaSearchLib;
  const client = algoliaFactory(ALGOLIA_APP_ID, ALGOLIA_ADMIN_KEY);
  algoliaIndex = client.initIndex(ALGOLIA_MESSAGES_INDEX);
}

const { enqueuePush } = require('./pushQueue');
const { checkRateLimit } = require('./rateLimit');
const { canSendDirectMessage } = require('./dmPolicy');
const {
  GROUP_MAX_PARTICIPANTS,
  GROUP_INVITE_BATCH_MAX,
  MAX_PENDING_JOIN_REQUESTS,
  UNREAD_INCREMENT_MAX_PARTICIPANTS,
} = require('./messagingLimits.cjs');

// ----------------------------------------------------------------------
//  LOGGING
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  CONCURRENCY LIMITER
// ----------------------------------------------------------------------
function createConcurrencyLimiter(maxConcurrent) {
  let running = 0;
  const queue = [];
  const runNext = () => {
    if (running >= maxConcurrent || queue.length === 0) return;
    const next = queue.shift();
    running++;
    next().finally(() => {
      running--;
      runNext();
    });
  };
  return function enqueue(fn) {
    return new Promise((resolve, reject) => {
      queue.push(async () => {
        try { resolve(await fn()); } catch (err) { reject(err); }
      });
      runNext();
    });
  };
}
const messageLimiter = createConcurrencyLimiter(5);

// ----------------------------------------------------------------------
//  SHARDED RATE LIMITER — shared implementation in ./rateLimit.js.
//  This module previously carried its own copy; the shared limiter keeps a
//  single shard algorithm and error contract across every endpoint.
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
//  TRANSACTION RETRY WRAPPER
// ----------------------------------------------------------------------
async function runTransactionWithRetry(updateFn, maxRetries = 5) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await db.runTransaction(updateFn);
    } catch (error) {
      if (attempt === maxRetries) throw error;
      log('WARN', `Transaction retry ${attempt}`, { error: error.message });
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 200));
    }
  }
}

// ----------------------------------------------------------------------
//  HELPERS
// ----------------------------------------------------------------------
async function getUserDisplayInfo(userId) {
  const userDoc = await db.collection('users').doc(userId).get();
  if (!userDoc.exists) return { displayName: `user ${String(userId || '').slice(0, 6)}`, photoURL: null };
  const u = userDoc.data();
  return { displayName: u.displayName || u.username || `user ${String(userId || '').slice(0, 6)}`, photoURL: u.photoURL || null };
}

/**
 * Check if sender is allowed to push‑notify recipient.
 * Reads the recipient's message permission from `user_settings/{recipientId}`.
 */
async function canSendPushToRecipient(senderId, recipientId) {
  // One policy implementation for blocks + `settings.privacy.allowDMs`
  // (shared with server paths that create a direct conversation).
  return canSendDirectMessage(senderId, recipientId);
}

// ======================================================================
//  1. searchMessages (Callable) – IMPLEMENTED
// ======================================================================
// ---------------------------------------------------------------------------
// N634 · legacy supergroup message shards -> canonical `messages`
//
// Supergroups wrote `conversations/{id}/messages_YYYY_MM`. A composite index is
// bound to a collection id, so a shard's own query (`isDeleted == false` +
// orderBy createdAt) could never be indexed once the month rolled over, and the
// chat stopped loading. Writes now always target `messages`; this callable
// folds the legacy shard documents into it, id-preserving and idempotent.
// Admin-only, one bounded page per invocation.
// ---------------------------------------------------------------------------
const MESSAGE_SHARD_PATTERN = /^messages_\d{4}_\d{2}$/;

exports.migrateMessageShards = functions.https.onCall(callableOptions(), async (data, context) => {
  const actorUid = await assertAdmin(context);
  const { conversationId = null, shardId = null, afterId = null, pageSize: rawPage = 100 } = data || {};
  const pageSize = Math.min(Math.max(1, Number(rawPage) || 100), 200);

  if (!conversationId) {
    // Discovery is bounded to groups that could have been sharded.
    const snap = await db.collection('conversations')
      .where('type', '==', 'group')
      .where('participantCount', '>=', 500)
      .limit(50)
      .get();
    return { success: true, conversationIds: snap.docs.map((d) => d.id) };
  }

  const convRef = db.collection('conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');

  if (!shardId) {
    const collections = await convRef.listCollections();
    return {
      success: true,
      shardIds: collections.map((c) => c.id).filter((id) => MESSAGE_SHARD_PATTERN.test(id)),
    };
  }
  if (!MESSAGE_SHARD_PATTERN.test(shardId)) {
    throw new functions.https.HttpsError('invalid-argument', 'Not a message shard collection.');
  }

  const canonical = convRef.collection('messages');
  let q = convRef.collection(shardId)
    .orderBy(admin.firestore.FieldPath.documentId())
    .limit(pageSize);
  if (afterId) q = q.startAfter(afterId);

  const page = await q.get();
  if (page.empty) {
    return { success: true, scanned: 0, copied: 0, alreadyPresent: 0, nextAfterId: null };
  }

  const existing = await db.getAll(...page.docs.map((doc) => canonical.doc(doc.id)));
  const existingIds = new Set(existing.filter((snap) => snap.exists).map((snap) => snap.id));

  const batch = db.batch();
  let copied = 0;
  let alreadyPresent = 0;
  page.docs.forEach((doc) => {
    if (existingIds.has(doc.id)) {
      alreadyPresent += 1;
      return;
    }
    // `_migratedFromShard` makes `onMessageCreated` skip the unread-counter
    // increment: the original message already counted once when it was sent.
    batch.set(canonical.doc(doc.id), {
      ...doc.data(),
      _migratedFromShard: true,
      _migratedAt: FieldValue.serverTimestamp(),
    });
    copied += 1;
  });
  if (copied > 0) await batch.commit();

  const nextAfterId = page.size === pageSize ? page.docs[page.docs.length - 1].id : null;
  const { writeAudit } = require('./admin');
  await writeAudit(actorUid, 'migrate_message_shards', `${conversationId}/${shardId}`, {
    scanned: page.size,
    copied,
    alreadyPresent,
  }, 'conversation');
  log('INFO', 'Message shard page migrated', { conversationId, shardId, scanned: page.size, copied, alreadyPresent });
  return { success: true, scanned: page.size, copied, alreadyPresent, nextAfterId };
});

exports.searchMessages = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const { conversationId, query, limit = 20 } = data;
  if (!conversationId || !query || typeof query !== 'string') {
    throw new functions.https.HttpsError('invalid-argument',
      'conversationId and query are required.');
  }

  await checkRateLimit(userId, 'searchMessages', 10, 60000);

  const convRef = db.collection('conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists || !(convSnap.data().participants || []).includes(userId)) {
    throw new functions.https.HttpsError('permission-denied',
      'You are not a participant of this conversation.');
  }

  // 1. Algolia search
  if (USE_ALGOLIA) {
    try {
      const results = await algoliaIndex.search(query, {
        filters: `conversationId:${conversationId}`,
        hitsPerPage: Math.min(limit, 100),
      });
      // Per-user deletion is not an index filter; a message the caller deleted
      // for themselves must not come back through the search path.
      const visibleHits = (results.hits || []).filter((hit) => (
        hit && hit.isDeleted !== true
        && !(Array.isArray(hit.deletedFor) && hit.deletedFor.includes(userId))
      ));
      return { success: true, results: visibleHits };
    } catch (err) {
      log('WARN', 'Algolia search failed, falling back to Firestore', { error: err.message });
    }
  }

  // 2. Firestore bounded case-insensitive search
  try {
    const shardPath = `conversations/${conversationId}/messages`;
    const [coll, docId, subColl] = shardPath.split('/');
    const messagesRef = db.collection(coll).doc(docId).collection(subColl);

    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const scanLimit = Math.min(Math.max(safeLimit * 4, 80), 200);
    const snapshot = await messagesRef
      .orderBy('createdAt', 'desc')
      .limit(scanLimit)
      .get();

    const needle = String(query || '').trim().toLowerCase();
    const results = [];
    for (const docSnap of snapshot.docs) {
      const data = docSnap.data() || {};
      if (data.isDeleted) continue;
      if (Array.isArray(data.deletedFor) && data.deletedFor.includes(userId)) continue;
      const haystack = [
        data.content,
        data.senderName,
        data.pollQuestion,
        data.media?.name,
        data.linkPreview?.title,
        data.linkPreview?.url,
        data.sharedContent?.title,
        ...(Array.isArray(data.pollOptions) ? data.pollOptions.map((o) => o?.label || o) : []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!needle || haystack.includes(needle)) {
        results.push({ id: docSnap.id, ...data });
        if (results.length >= safeLimit) break;
      }
    }
    log('INFO', 'Search completed via Firestore', { userId, conversationId, hitCount: results.length });
    return { success: true, results };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    log('ERROR', 'Search failed', { userId, error: error.message });
    throw new functions.https.HttpsError('unavailable', 'Message search is temporarily unavailable. Please try again.');
  }
});

// ======================================================================
//  2. scheduledMessageDispatcher (every 1 minute) – atomic & idempotent
// ======================================================================
async function processScheduledMessage(docRef) {
  const result = await runTransactionWithRetry(async (t) => {
    const freshSnap = await t.get(docRef);
    const fresh = freshSnap.data();
    if (!fresh || fresh.status !== 'pending') return null;

    const { conversationId, senderId, data: messageData } = fresh;
    if (!conversationId || !senderId || !messageData) {
      t.update(docRef, { status: 'failed', error: 'Invalid metadata', updatedAt: FieldValue.serverTimestamp() });
      return null;
    }

    const convRef = db.collection('conversations').doc(conversationId);
    const convSnap = await t.get(convRef);
    if (!convSnap.exists) {
      t.update(docRef, { status: 'failed', error: 'Conversation not found', updatedAt: FieldValue.serverTimestamp() });
      return null;
    }
    const conv = convSnap.data();
    const scheduledParticipants = Array.isArray(conv.participants) ? conv.participants : [];

    // A scheduled send must re-check the same gates as a live send: the sender
    // may have left or been removed, been silenced, or one of the two parties
    // may have blocked the other since the message was queued.
    if (!scheduledParticipants.includes(senderId)) {
      t.update(docRef, { status: 'failed', error: 'Sender is no longer a participant', updatedAt: FieldValue.serverTimestamp() });
      return null;
    }
    if (Array.isArray(conv.silencedBy) && conv.silencedBy.includes(senderId)) {
      t.update(docRef, { status: 'failed', error: 'Sender is muted in this conversation', updatedAt: FieldValue.serverTimestamp() });
      return null;
    }
    if (conv.type === 'channel') {
      const isAdmin = (conv.admins || []).includes(senderId);
      const isMod = (conv.moderators || []).includes(senderId);
      if (!isAdmin && !isMod) {
        t.update(docRef, { status: 'failed', error: 'Channel posting denied', updatedAt: FieldValue.serverTimestamp() });
        return null;
      }
    }
    if (conv.type === 'direct') {
      const otherId = scheduledParticipants.find((id) => id !== senderId);
      if (otherId && await isPairBlocked(senderId, otherId, t)) {
        t.update(docRef, { status: 'failed', error: 'Blocked recipient', updatedAt: FieldValue.serverTimestamp() });
        return null;
      }
    }

    const senderProfile = await getUserDisplayInfo(senderId);
    const now = FieldValue.serverTimestamp();
    const messageId = admin.firestore().collection('_').doc().id;
    const message = {
      id: messageId,
      conversationId,
      senderId,
      senderName: senderProfile.displayName,
      senderPhoto: senderProfile.photoURL,
      type: messageData.type || 'text',
      content: messageData.content || '',
      mentions: messageData.mentions || [],
      replyTo: messageData.replyTo || null,
      forwardFrom: messageData.forwardFrom || null,
      threadId: messageData.threadId || null,
      threadDepth: messageData.threadDepth || 0,
      reactions: {},
      isEdited: false,
      isDeleted: false,
      deletedFor: [],
      readBy: [],
      deliveredTo: [],
      createdAt: now,
      updatedAt: now,
      ttlExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      encrypted: false,
    };

    const messagesRef = convRef.collection('messages').doc(messageId);
    const lastMsgRef = db.collection('last_messages').doc(conversationId);
    t.set(messagesRef, message);
    t.set(lastMsgRef, {
      messageId,
      text: message.content?.length > 50 ? message.content.slice(0, 50) + '…' : (message.content || ''),
      senderId,
      type: message.type,
      timestamp: now,
      updatedAt: now,
    });
    t.update(convRef, { lastActivity: now, updatedAt: now });
    t.update(docRef, {
      status: 'sent',
      sentAt: now,
      processingStartedAt: now,
    });

    log('INFO', 'Scheduled message sent atomically', { messageId, conversationId });
    return {
      conversationId,
      senderId,
      messageId,
      content: message.content,
      participants: conv.participants || [],
      mutedBy: conv.mutedBy || [],
      senderName: senderProfile.displayName,
      isGroup: conv.type === 'group',
      conversationName: conv.name || null,
    };
  });

  if (!result) return;

  const { participants, mutedBy, senderId, conversationId, messageId, content, senderName, isGroup, conversationName } = result;
  const recipients = participants.filter(uid => uid !== senderId && !mutedBy.includes(uid));
  const notificationType = isGroup ? 'group_message' : 'message';
  const title = isGroup ? `${senderName} in ${conversationName || 'your group'}` : `Message from ${senderName}`;
  const preview = content ? String(content).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  // Scheduled messages are a server producer, so the client-side push path's
  // message-preview opt-out must be applied here too. One batched read avoids a
  // per-recipient lookup; a failed read fails open like shouldDeliver().
  let previewDisabled = new Set();
  if (recipients.length > 0) {
    try {
      const prefSnaps = await db.getAll(...recipients.map((uid) => db.collection('user_settings').doc(uid)));
      previewDisabled = new Set(
        prefSnaps
          .filter((snap) => snap.exists && (snap.data()?.notificationPreferences?.messagePreview === false || snap.data()?.notificationPreferences?.hidePreview === true))
          .map((snap) => snap.id)
      );
    } catch (error) {
      log('WARN', 'Scheduled message preview preference read failed', { error: error.message });
    }
  }
  // A scheduled send never goes through the client `sendNotification` path, so
  // this dispatcher is the only producer of its inbox row. `writeNotification`
  // applies block, preference and DND gates; the push below is gated separately.
  await Promise.allSettled(recipients.map((uid) => writeNotification(uid, {
    id: `msg_${messageId}`,
    type: notificationType,
    title,
    message: previewDisabled.has(uid) ? 'Sent you a new message' : (preview || 'Sent you a message'),
    senderId,
    senderName,
    actionUrl: `/messages/${conversationId}`,
    metadata: { conversationId, messageId },
  })));

  const pushPromises = recipients
    .map(async (uid) => {
      const allowed = await canSendPushToRecipient(senderId, uid);
      if (!allowed) return;
      enqueuePush(uid, {
        type: notificationType,
        title,
        body: previewDisabled.has(uid) ? 'Sent you a new message' : preview,
        senderId,
        data: { conversationId, messageId, senderId, actionUrl: `/messages/${conversationId}` },
      }).catch(err => log('WARN', 'Push failed for scheduled msg', { uid, error: err.message }));
    });
  await Promise.allSettled(pushPromises);
}

exports.scheduledMessageDispatcher = functions.pubsub
  .schedule('every 1 minutes')
  .onRun(async (_context) => {
    const now = new Date();
    const BATCH_LIMIT = 100;
    try {
      const pendingSnap = await db.collection('scheduled_messages')
        .where('scheduleAt', '<=', Timestamp.fromDate(now))
        .where('status', '==', 'pending')
        .limit(BATCH_LIMIT)
        .get();
      if (pendingSnap.empty) return null;

      const tasks = pendingSnap.docs.map(doc =>
        messageLimiter(() => processScheduledMessage(doc.ref))
      );
      const results = await Promise.allSettled(tasks);
      let sent = 0, failed = 0;
      results.forEach(r => {
        if (r.status === 'fulfilled') sent++;
        else { failed++; log('ERROR', 'Scheduled processing failed', { error: r.reason?.message }); }
      });
      log('INFO', 'Scheduled dispatch batch completed', { sent, failed });
      return null;
    } catch (error) {
      log('ERROR', 'Dispatcher crashed', { error: error.message });
      return null;
    }
  });

// ======================================================================
//  2b. Stuck scheduled message recovery
// ======================================================================
exports.recoverStuckScheduledDispatch = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async (_context) => {
    const stuckTimeout = new Date(Date.now() - 5 * 60 * 1000);
    const stuckSnap = await db.collection('scheduled_messages')
      .where('status', '==', 'processing')
      .where('processingStartedAt', '<', Timestamp.fromDate(stuckTimeout))
      .limit(50)
      .get();
    if (stuckSnap.empty) return null;

    const batch = db.batch();
    let recovered = 0;
    stuckSnap.forEach(doc => {
      batch.update(doc.ref, {
        status: 'pending',
        processingError: 'Recovered from stuck processing',
        updatedAt: FieldValue.serverTimestamp(),
      });
      recovered++;
    });
    await batch.commit();
    log('INFO', 'Recovered stuck scheduled messages', { recovered });
    return null;
  });

// ======================================================================
//  3. callSignaling (Callable)
// ======================================================================
exports.callSignaling = functions.https.onCall(callableOptions(), async (data, context) => {
  const userId = getUserIdFromContext(context);
  const { callId, sdp, type, conversationId } = data;
  if (!callId || !sdp || !type || !['offer', 'answer', 'ice-candidate'].includes(type)) {
    throw new functions.https.HttpsError('invalid-argument',
      'callId, sdp, and type (offer|answer|ice-candidate) are required.');
  }

  await checkRateLimit(userId, 'callSignaling', 30, 60000);

  try {
    const callRef = db.collection('calls').doc(callId);
    const callDoc = await callRef.get();

    if (!callDoc.exists) {
      // Only `initiateCall` may create a call document: it enforces
      // `whoCanCall`, blocks, the participant cap and the rate limit. A
      // signalling callable that creates a missing doc bypasses all of them.
      throw new functions.https.HttpsError('failed-precondition',
        'Call has not been started. Start the call first.');
    }
    const callData = callDoc.data();
    const convId = callData.conversationId || conversationId;
    if (!convId) {
      throw new functions.https.HttpsError('failed-precondition', 'Call is orphaned – no conversation.');
    }
    const convSnap = await db.collection('conversations').doc(convId).get();
    if (!convSnap.exists || !(convSnap.data().participants || []).includes(userId)) {
      throw new functions.https.HttpsError('permission-denied',
        'You are not a participant of this conversation.');
    }
    if (!(callData.participants || []).includes(userId)) {
      await callRef.update({
        participants: admin.firestore.FieldValue.arrayUnion(userId),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    await callRef.collection('signals').doc().set({
      type,
      sdp,
      userId,
      createdAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    log('INFO', 'Signalling message stored', { callId, type, userId });
    return { success: true };
  } catch (error) {
    if (error instanceof functions.https.HttpsError) throw error;
    log('ERROR', 'Call signalling failed', { callId, error: error.message });
    throw new functions.https.HttpsError('unavailable', 'Call signaling is temporarily unavailable. Please try again.');
  }
});

// ======================================================================
//  4. cleanupOldCalls (scheduled every 24 hours) – deletes only ended calls
// ======================================================================
async function deleteSignalsSubcollection(callRef, pageSize = 500) {
  const signalsRef = callRef.collection('signals');
  let deleted = 0;
  let lastDoc = null;
  let loops = 0;
  const MAX_LOOPS = 100;

  while (loops < MAX_LOOPS) {
    loops++;
    let q = signalsRef.orderBy('__name__').limit(pageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;

    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    deleted += snap.size;
    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < pageSize) break;
  }
  return deleted;
}

exports.cleanupOldCalls = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async (_context) => {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    // Drain the whole backlog: re-query a bounded page until nothing matches.
    // Each page is deleted before the next read, so no cursor is needed and a
    // backlog larger than one page is not left behind (the old single `limit`
    // read only ever cleaned 200 calls per day).
    let totalDeleted = 0;
    for (;;) {
      const snaps = await db.collection('calls')
        .where('status', 'in', ['ended', 'terminated', 'completed', 'failed', 'rejected', 'missed', 'cancelled', 'timed_out'])
        .where('createdAt', '<', Timestamp.fromDate(cutoff))
        .limit(200)
        .get();
      if (snaps.empty) break;
      for (const doc of snaps.docs) {
        const deletedSignals = await deleteSignalsSubcollection(doc.ref);
        await doc.ref.delete();
        totalDeleted += 1 + deletedSignals;
      }
      if (snaps.size < 200) break;
    }
    if (totalDeleted) log('INFO', 'Old calls cleaned up', { totalDeleted });
    return null;
  });

// ==================== REQUIRED FIRESTORE INDEXES ====================
/*
  1. scheduled_messages: status ASC, scheduleAt ASC  → dispatcher
  2. scheduled_messages: status ASC, processingStartedAt ASC  → stuck recovery
  3. For each conversation's messages subcollection:
       content ASC, createdAt DESC  → search fallback
  4. calls: status ASC, createdAt ASC → cleanup (with status filter)
  5. users: no extra index — allowDMs lives at users/{uid}.settings.privacy.allowDMs
*/

// Roadmap: end-to-end encryption. Implement Signal Protocol / ECDH + AES-GCM.
// The client encrypts the payload and the server stores only encrypted blobs,
// with security rules enforcing encrypted content. Tracked work, not shipped
// behavior.

// ======================================================================
//  UNREAD COUNTERS — server-authoritative increments
//  Triggered on every message create (both the flat messages subcollection
//  and the supergroup monthly shards). Client-side writes to other users'
//  counters are denied by rules; this trigger is the only writer.
//  Cost: 1 read (conversation) + up to N shard writes for N participants —
//  bounded to conversations ≤ 200 participants (same bound as the client
//  inbox); larger groups rely on the lastRead position instead.
// ======================================================================
const UNREAD_SHARD_COUNT = 10;
const UNREAD_TOTAL_SHARD_COUNT = 10;

function toMillis(value) {
  if (!value) return null;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

async function incrementUnreadForMessage(conversationId, senderId, messageId, createdAt, options = {}) {
  try {
    const convSnap = await db.collection('conversations').doc(conversationId).get();
    if (!convSnap.exists) return;
    const conv = convSnap.data();
    const participants = Array.isArray(conv.participants) ? conv.participants : [];

    // Restore thread visibility for any recipient who previously deleted ("hiddenFor")
    // this conversation when a genuine non-system message arrives.
    const existingHidden = Array.isArray(conv.hiddenFor) ? conv.hiddenFor : [];
    const recipientsToUnhide = options.messageType === 'system'
      ? []
      : existingHidden.filter((uid) => uid !== senderId && participants.includes(uid));

    if (conv.type === 'channel') {
      if (recipientsToUnhide.length > 0) {
        await convSnap.ref.update({
          hiddenFor: FieldValue.arrayRemove(...recipientsToUnhide),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return;
    }
    if (participants.length > UNREAD_INCREMENT_MAX_PARTICIPANTS) return;
    if (participants.length <= 1) return;

    // A message that predates a participant's `lastRead` watermark has already
    // been read. This trigger can run late (retry/backlog), so incrementing
    // unconditionally re-arms a badge the recipient had already cleared.
    const messageMs = toMillis(createdAt);
    const lastRead = conv.lastRead || {};
    const hasRead = (uid) => {
      if (messageMs === null) return false;
      const readMs = toMillis(lastRead[uid]);
      return readMs !== null && readMs >= messageMs;
    };

    // Note: `disableReadReceipts` only hides outbound read/delivered receipts;
    // recipient unread badge counters must still advance reliably.
    const batch = db.batch();
    let ops = 0;
    if (recipientsToUnhide.length > 0) {
      batch.update(convSnap.ref, {
        hiddenFor: FieldValue.arrayRemove(...recipientsToUnhide),
        updatedAt: FieldValue.serverTimestamp(),
      });
      ops += 1;
    }
    for (const userId of participants) {
      if (userId === senderId) continue;
      if (hasRead(userId)) continue;
      const counterId = `unread_${conversationId}_${userId}`;
      const shard = Math.floor(Math.random() * UNREAD_SHARD_COUNT);
      const shardRef = db.collection('unread_counters').doc(counterId).collection('shards').doc(String(shard));
      batch.set(shardRef, {
        count: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      const totalShard = Math.floor(Math.random() * UNREAD_TOTAL_SHARD_COUNT);
      const totalRef = db.collection('user_unread_totals').doc(userId).collection('shards').doc(String(totalShard));
      batch.set(totalRef, {
        count: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      ops += 2;
      // Firestore's hard batch limit is 500 writes. The group cap is 250
      // participants, so 249 recipients × 2 counter writes + the optional
      // unhide update fits; a 400 cap silently left the last members without
      // an unread badge.
      if (ops >= 500) break;
    }
    if (ops > 0) await batch.commit();
    log('INFO', 'Unread counters incremented', { conversationId, senderId, messageId, recipients: participants.length - 1, unhidden: recipientsToUnhide.length });
  } catch (err) {
    log('WARN', 'Unread counter increment failed', { conversationId, error: err.message });
  }
}

exports.onMessageCreated = functions.firestore
  .document('conversations/{conversationId}/messages/{messageId}')
  .onCreate(async (snap, context) => {
    const data = snap.data() || {};
    // A shard-migration copy is an old message: it already counted once.
    if (data._migratedFromShard === true) return;
    const createdAt = data.createdAt || FieldValue.serverTimestamp();
    await incrementUnreadForMessage(context.params.conversationId, data.senderId || 'system', context.params.messageId, createdAt, { messageType: data.type || 'text' });
  });

exports.onShardedMessageCreated = functions.firestore
  .document('conversations/{conversationId}/messages_{year}_{month}/{messageId}')
  .onCreate(async (snap, context) => {
    const data = snap.data() || {};
    await incrementUnreadForMessage(context.params.conversationId, data.senderId || 'system', context.params.messageId, data.createdAt || FieldValue.serverTimestamp(), { messageType: data.type || 'text' });
  });

async function decrementUnreadForDeletedMessage(conversationId, messageData, messageId) {
  try {
    const convSnap = await db.collection('conversations').doc(conversationId).get();
    if (!convSnap.exists) return;
    const conv = convSnap.data();
    if (conv.type === 'channel') return;
    const participants = Array.isArray(conv.participants) ? conv.participants : [];
    if (participants.length > UNREAD_INCREMENT_MAX_PARTICIPANTS || participants.length <= 1) return;

    const senderId = messageData?.senderId || 'system';
    const deletedBy = messageData?.deletedBy || null;
    const readBy = new Set(Array.isArray(messageData?.readBy) ? messageData.readBy : []);
    // Read state is the per-participant `lastRead` watermark; `readBy` is only
    // written by the legacy receipt path, so trusting it alone decremented the
    // counter of everyone who had already read the message (negative unread).
    const lastRead = conv.lastRead || {};
    const messageMs = toMillis(messageData?.createdAt);
    const hasRead = (uid) => {
      if (readBy.has(uid)) return true;
      const readMs = toMillis(lastRead[uid]);
      return messageMs !== null && readMs !== null && readMs >= messageMs;
    };

    const batch = db.batch();
    let ops = 0;
    for (const userId of participants) {
      // Caller's own unread counter is decremented inside the client delete transaction.
      if (userId === senderId || userId === deletedBy || hasRead(userId)) continue;
      const counterId = `unread_${conversationId}_${userId}`;
      const shard = Math.floor(Math.random() * UNREAD_SHARD_COUNT);
      const shardRef = db.collection('unread_counters').doc(counterId).collection('shards').doc(String(shard));
      batch.set(shardRef, {
        count: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      const totalShard = Math.floor(Math.random() * UNREAD_TOTAL_SHARD_COUNT);
      const totalRef = db.collection('user_unread_totals').doc(userId).collection('shards').doc(String(totalShard));
      batch.set(totalRef, {
        count: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      ops += 2;
      // Same 500-write batch ceiling as the increment path; a 250-member group
      // needs 498 decrements.
      if (ops >= 500) break;
    }
    if (ops > 0) await batch.commit();
    log('INFO', 'Unread counters decremented on deleteForEveryone', { conversationId, messageId, ops });
  } catch (err) {
    log('WARN', 'Unread counter decrement on deleteForEveryone failed', { conversationId, messageId, error: err.message });
  }
}

exports.onMessageDeletedForEveryone = functions.firestore
  .document('conversations/{conversationId}/messages/{messageId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (before.isDeleted === true || after.isDeleted !== true) return;
    // A migrated shard copy never incremented the unread counters.
    if (after._migratedFromShard === true) return;
    await decrementUnreadForDeletedMessage(context.params.conversationId, after, context.params.messageId);
  });

exports.onShardedMessageDeletedForEveryone = functions.firestore
  .document('conversations/{conversationId}/messages_{year}_{month}/{messageId}')
  .onUpdate(async (change, context) => {
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (before.isDeleted === true || after.isDeleted !== true) return;
    await decrementUnreadForDeletedMessage(context.params.conversationId, after, context.params.messageId);
  });

// Join a group via an invite link. This MUST run server-side: adding yourself
// to `participants` is exactly the write the `conversations` update rule
// refuses for a non-admin, so the client `joinGroupViaInvite` transaction was
// always denied and the invite link did nothing. The Admin SDK bypasses rules,
// so the join is validated here (expiry, max uses) and applied atomically.
exports.joinGroupViaInvite = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const { inviteId } = data || {};
  if (!inviteId || typeof inviteId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'inviteId is required.');
  }

  await checkRateLimit(uid, 'joinGroupViaInvite', 10, 60000);

  const inviteRef = db.collection('group_invites').doc(inviteId);

  const outcome = await db.runTransaction(async (transaction) => {
    const inviteSnap = await transaction.get(inviteRef);
    if (!inviteSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Invite not found.');
    }
    const invite = inviteSnap.data();
    if (invite.revoked === true) {
      throw new functions.https.HttpsError('failed-precondition', 'Invite has been revoked.');
    }

    const conversationId = invite.conversationId;
    if (!conversationId || typeof conversationId !== 'string') {
      throw new functions.https.HttpsError('failed-precondition', 'Invite is not linked to a conversation.');
    }

    const convRef = db.collection('conversations').doc(conversationId);
    const convSnap = await transaction.get(convRef);
    if (!convSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Conversation not found.');
    }
    const conv = convSnap.data();
    const participants = Array.isArray(conv.participants) ? conv.participants : [];
    const alreadyMember = participants.includes(uid);
    if (!alreadyMember && participants.length >= GROUP_MAX_PARTICIPANTS) {
      throw new functions.https.HttpsError('resource-exhausted', 'This group is full.');
    }

    const ownerUid = conv.ownerId || conv.createdBy;
    if (ownerUid && ownerUid !== uid) {
      if (await isPairBlocked(uid, ownerUid, transaction)) {
        throw new functions.https.HttpsError('permission-denied', 'Cannot join a group hosted by a blocked account.');
      }
    }

    const expiresMs = invite.expiresAt && typeof invite.expiresAt.toDate === 'function'
      ? invite.expiresAt.toDate().getTime()
      : null;
    if (expiresMs && expiresMs < Date.now()) {
      throw new functions.https.HttpsError('failed-precondition', 'Invite has expired.');
    }
    if (!alreadyMember && invite.maxUses && (invite.uses || 0) >= invite.maxUses) {
      throw new functions.https.HttpsError('failed-precondition', 'Invite has reached its maximum uses.');
    }

    if (alreadyMember) {
      return { conversationId, alreadyMember: true, pendingApproval: false };
    }

    if (conv.settings?.approvalRequired === true) {
      if (conv.joinRequests?.[uid]?.status === 'pending') {
        return { conversationId, alreadyMember: false, pendingApproval: true, alreadyRequested: true };
      }
      if (Object.keys(conv.joinRequests || {}).length >= MAX_PENDING_JOIN_REQUESTS) {
        throw new functions.https.HttpsError('resource-exhausted', 'The join-request queue for this group is full.');
      }
      transaction.update(convRef, {
        [`joinRequests.${uid}`]: {
          userId: uid,
          inviteId,
          status: 'pending',
          requestedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      // Consume the invite on the request, not on approval: otherwise a
      // single-use link could be used to queue unlimited pending requests.
      transaction.update(inviteRef, { uses: FieldValue.increment(1) });
      return { conversationId, alreadyMember: false, pendingApproval: true, alreadyRequested: false };
    }

    transaction.update(convRef, {
      participants: FieldValue.arrayUnion(uid),
      hiddenFor: FieldValue.arrayRemove(uid),
      [`roles.${uid}`]: 'member',
      participantCount: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(inviteRef, { uses: FieldValue.increment(1) });

    const msgRef = convRef.collection('messages').doc();
    transaction.set(msgRef, {
      id: msgRef.id,
      conversationId,
      type: 'system',
      eventType: 'user_joined_via_invite',
      eventData: { userId: uid },
      senderId: 'system',
      senderName: 'System',
      createdAt: FieldValue.serverTimestamp(),
      isSystem: true,
    });

    return { conversationId, alreadyMember: false, pendingApproval: false };
  });

  // An invite can land in the approval queue just like a direct request; the
  // reviewers must be told, or the request sits invisible until someone opens
  // group settings.
  if (outcome?.pendingApproval && !outcome.alreadyRequested) {
    try {
      const convSnap = await db.collection('conversations').doc(outcome.conversationId).get();
      const conv = convSnap.exists ? (convSnap.data() || {}) : {};
      const roleReviewers = Object.entries(conv.roles || {})
        .filter(([, role]) => role === 'admin' || role === 'moderator')
        .map(([id]) => id);
      const reviewers = [...new Set([
        ...(conv.ownerId ? [conv.ownerId] : []),
        ...(conv.createdBy ? [conv.createdBy] : []),
        ...(Array.isArray(conv.admins) ? conv.admins : []),
        ...(Array.isArray(conv.moderators) ? conv.moderators : []),
        ...roleReviewers,
      ])].filter((id) => id && id !== uid);
      let senderName = `user ${String(uid).slice(0, 6)}`;
      const profile = await db.collection('users').doc(uid).get().catch(() => null);
      if (profile?.exists) {
        senderName = profile.data()?.displayName || profile.data()?.username || senderName;
      }
      const actionUrl = `/messages/${outcome.conversationId}/info`;
      await Promise.all(reviewers.map(async (reviewerId) => {
        await writeNotification(reviewerId, {
          type: 'group_join_request',
          title: 'New request to join a group',
          message: `${senderName} wants to join the group`,
          senderId: uid,
          senderName,
          actionUrl,
          metadata: { conversationId: outcome.conversationId, event: 'join_request', inviteId },
        }).catch((err) => log('WARN', 'invite join request notification failed', { reviewerId, error: err.message }));
        await enqueuePush(reviewerId, {
          type: 'group_join_request',
          senderId: uid,
          title: 'New request to join a group',
          body: `${senderName} wants to join the group`,
          conversationId: outcome.conversationId,
          clickAction: actionUrl,
          data: { conversationId: outcome.conversationId, senderId: uid },
        }).catch((err) => log('WARN', 'invite join request push failed', { reviewerId, error: err.message }));
      }));
    } catch (err) {
      log('WARN', 'invite join request reviewer notification failed', { inviteId, error: err.message });
    }
  }

  log('INFO', 'Group invite processed', { uid, inviteId, ...outcome });
  return { success: true, ...outcome };
});

// ======================================================================
//  PART 2: SERVER-AUTHORITATIVE GROUP GOVERNANCE, INVITES & MENTIONS
// ======================================================================
const crypto = require('node:crypto');
const { writeNotification } = require('./notificationWriter');

const GROUP_ROLE_RANK = { owner: 4, admin: 3, moderator: 2, member: 1 };

function resolveGroupRole(conv, uid) {
  if (!conv || !uid) return null;
  if (!(conv.participants || []).includes(uid) && conv.ownerId !== uid && conv.createdBy !== uid) {
    return null;
  }
  if (conv.ownerId === uid || (!conv.ownerId && conv.createdBy === uid)) return 'owner';
  if (conv.roles?.[uid] && GROUP_ROLE_RANK[conv.roles[uid]]) return conv.roles[uid];
  if ((conv.admins || []).includes(uid)) return 'admin';
  if ((conv.moderators || []).includes(uid)) return 'moderator';
  return 'member';
}

async function isPairBlocked(a, b, transaction = null) {
  if (!a || !b || a === b) return false;
  // Actor-field queries, not canonical ids: legacy block rows can carry an
  // arbitrary document id (N842), and a missed block would let a blocked pair
  // keep messaging / push-notifying each other.
  const read = (q) => (transaction ? transaction.get(q) : q.get());
  const [ab, ba] = await Promise.all([
    read(db.collection('blocks').where('blockerId', '==', a).where('blockedId', '==', b).limit(1)),
    read(db.collection('blocks').where('blockerId', '==', b).where('blockedId', '==', a).limit(1)),
  ]);
  return !ab.empty || !ba.empty;
}

async function canAddTargetToGroup(actorUid, targetUid) {
  if (actorUid === targetUid) return true;
  if (await isPairBlocked(actorUid, targetUid)) return false;

  const targetSnap = await db.collection('users').doc(targetUid).get();
  if (!targetSnap.exists) return false;
  const scope = targetSnap.data()?.settings?.privacy?.whoCanAddToGroups || 'everyone';
  if (scope === 'none') return false;
  if (scope === 'everyone') return true;
  if (scope === 'friends') {
    const [f1, f2] = await Promise.all([
      db.collection('follows').where('followerId', '==', actorUid).where('followingId', '==', targetUid).limit(1).get(),
      db.collection('follows').where('followerId', '==', targetUid).where('followingId', '==', actorUid).limit(1).get(),
    ]);
    return !f1.empty && !f2.empty;
  }
  if (scope === 'followers') {
    // The actor must follow the target (the actor is one of the target's
    // followers). Reading the reverse edge allowed people the target follows
    // to add them while blocking their actual followers.
    const f = await db.collection('follows')
      .where('followerId', '==', actorUid)
      .where('followingId', '==', targetUid)
      .limit(1)
      .get();
    return !f.empty;
  }
  return true;
}

function normalizeGroupPolicy(val, allowed, fallback) {
  const mapped = val === 'all' ? 'everyone' : val;
  return allowed.includes(mapped) ? mapped : fallback;
}

exports.createGroupConversation = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createGroupConversation', 10, 60000);

  const { name, description = '', photoURL = null, memberIds = [], settings = {} } = data || {};
  const cleanedName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
  if (!cleanedName) {
    throw new functions.https.HttpsError('invalid-argument', 'A group name is required.');
  }

  const candidateIds = [...new Set(
    (Array.isArray(memberIds) ? memberIds : [])
      .filter((id) => typeof id === 'string' && id.trim() && id !== uid)
      .slice(0, GROUP_INVITE_BATCH_MAX)
  )];

  const allowedMembers = [uid];
  const skippedInvitees = [];
  for (const targetUid of candidateIds) {
    const ok = await canAddTargetToGroup(uid, targetUid);
    if (ok) allowedMembers.push(targetUid);
    else skippedInvitees.push(targetUid);
  }

  const convRef = db.collection('conversations').doc();
  const safeSettings = {
    whoCanSend: normalizeGroupPolicy(settings?.whoCanSend, ['everyone', 'moderators', 'admins'], 'everyone'),
    whoCanInvite: normalizeGroupPolicy(settings?.whoCanInvite, ['everyone', 'moderators', 'admins'], 'moderators'),
    whoCanEditInfo: normalizeGroupPolicy(settings?.whoCanEditInfo, ['everyone', 'moderators', 'admins'], 'admins'),
    whoCanModerate: normalizeGroupPolicy(settings?.whoCanModerate, ['moderators', 'admins'], 'moderators'),
    whoCanPin: normalizeGroupPolicy(settings?.whoCanPin, ['everyone', 'moderators', 'admins'], 'moderators'),
    approvalRequired: settings?.approvalRequired === true,
  };

  const roles = { [uid]: 'owner' };
  for (const m of allowedMembers) {
    if (m !== uid) roles[m] = 'member';
  }

  const now = FieldValue.serverTimestamp();
  const groupDoc = {
    id: convRef.id,
    type: 'group',
    name: cleanedName,
    description: typeof description === 'string' ? description.trim().slice(0, 500) : '',
    photoURL: typeof photoURL === 'string' && photoURL.trim() ? photoURL.trim().slice(0, 500) : null,
    ownerId: uid,
    createdBy: uid,
    participants: allowedMembers,
    participantCount: allowedMembers.length,
    admins: [uid],
    moderators: [],
    mutedMembers: [],
    roles,
    settings: safeSettings,
    joinRequests: {},
    isActive: true,
    mutedBy: [],
    pinnedBy: [],
    archivedBy: [],
    pinnedMessages: [],
    lastRead: { [uid]: now },
    createdAt: now,
    updatedAt: now,
    lastActivity: now,
  };

  await convRef.set(groupDoc);
  const sysMsgRef = convRef.collection('messages').doc();
  await sysMsgRef.set({
    id: sysMsgRef.id,
    conversationId: convRef.id,
    type: 'system',
    senderId: 'system',
    senderName: 'System',
    content: `Group "${cleanedName}" created`,
    eventType: 'group_created',
    isSystem: true,
    isDeleted: false,
    deletedFor: [],
    readBy: [],
    deliveredTo: [],
    createdAt: now,
  });

  await db.collection('last_messages').doc(convRef.id).set({
    messageId: sysMsgRef.id,
    senderId: 'system',
    type: 'system',
    text: `Group "${cleanedName}" created`,
    timestamp: now,
    updatedAt: now,
  });

  return {
    success: true,
    conversationId: convRef.id,
    addedCount: allowedMembers.length,
    skippedInvitees,
  };
});

exports.manageGroupMember = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'manageGroupMember', 40, 60000);

  const { conversationId, targetUserId, action, role = null, muted = null } = data || {};
  const validActions = ['add', 'remove', 'leave', 'assignRole', 'toggleMuteMember'];
  if (!conversationId || !validActions.includes(action)) {
    throw new functions.https.HttpsError('invalid-argument', 'conversationId and valid action required.');
  }

  const targetUid = action === 'leave' ? uid : targetUserId;
  if (!targetUid || typeof targetUid !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'targetUserId is required.');
  }

  const convRef = db.collection('conversations').doc(conversationId);
  await db.runTransaction(async (tx) => {
    const convSnap = await tx.get(convRef);
    if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
    const conv = convSnap.data();
    if (conv.type !== 'group' && conv.type !== 'channel') {
      throw new functions.https.HttpsError('failed-precondition', 'Only group/channel conversations support member management.');
    }

    const actorRole = resolveGroupRole(conv, uid);
    if (!actorRole) throw new functions.https.HttpsError('permission-denied', 'You are not a member of this group.');
    const actorRank = GROUP_ROLE_RANK[actorRole] || 0;
    const targetRole = resolveGroupRole(conv, targetUid);
    const targetRank = GROUP_ROLE_RANK[targetRole] || 0;

    let systemEvent = null;

    if (action === 'add') {
      if ((conv.participants || []).length >= GROUP_MAX_PARTICIPANTS) {
        throw new functions.https.HttpsError('resource-exhausted', 'This group is full.');
      }
      const invitePolicy = normalizeGroupPolicy(conv.settings?.whoCanInvite, ['everyone', 'moderators', 'admins'], 'moderators');
      const minRank = invitePolicy === 'everyone' ? 1 : invitePolicy === 'admins' ? 3 : 2;
      if (actorRank < minRank) {
        throw new functions.https.HttpsError('permission-denied', 'You do not have permission to invite members.');
      }
      if ((conv.participants || []).includes(targetUid)) return;
      const ok = await canAddTargetToGroup(uid, targetUid);
      if (!ok) {
        throw new functions.https.HttpsError('permission-denied', 'Recipient privacy settings or a block prevent adding them.');
      }
      const addPatch = {
        participants: FieldValue.arrayUnion(targetUid),
        hiddenFor: FieldValue.arrayRemove(targetUid),
        [`roles.${targetUid}`]: 'member',
        participantCount: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (conv.joinRequests && conv.joinRequests[targetUid]) {
        addPatch[`joinRequests.${targetUid}`] = FieldValue.delete();
      }
      tx.update(convRef, addPatch);
      systemEvent = {
        eventType: 'participants_added',
        content: 'Member added to group',
        eventData: { addedBy: uid, addedUsers: [targetUid] },
      };
    } else if (action === 'leave') {
      const remaining = (conv.participants || []).filter((p) => p !== uid);
      if (actorRole === 'owner' && remaining.length > 0) {
        throw new functions.https.HttpsError('failed-precondition', 'Transfer ownership to another member before leaving.');
      }
      const leavePatch = {
        participants: FieldValue.arrayRemove(uid),
        admins: FieldValue.arrayRemove(uid),
        moderators: FieldValue.arrayRemove(uid),
        mutedMembers: FieldValue.arrayRemove(uid),
        silencedBy: FieldValue.arrayRemove(uid),
        hiddenFor: FieldValue.arrayUnion(uid),
        [`roles.${uid}`]: FieldValue.delete(),
        participantCount: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (remaining.length === 0) {
        leavePatch.isActive = false;
      }
      tx.update(convRef, leavePatch);
      systemEvent = {
        eventType: 'user_left',
        content: 'A member left the group',
        eventData: { userId: uid },
      };
    } else if (action === 'remove') {
      if (actorRank < 2 || targetUid === uid || actorRank <= targetRank) {
        throw new functions.https.HttpsError('permission-denied', 'Cannot remove a member of equal or higher rank.');
      }
      tx.update(convRef, {
        participants: FieldValue.arrayRemove(targetUid),
        admins: FieldValue.arrayRemove(targetUid),
        moderators: FieldValue.arrayRemove(targetUid),
        mutedMembers: FieldValue.arrayRemove(targetUid),
        silencedBy: FieldValue.arrayRemove(targetUid),
        hiddenFor: FieldValue.arrayUnion(targetUid),
        [`roles.${targetUid}`]: FieldValue.delete(),
        participantCount: FieldValue.increment(-1),
        updatedAt: FieldValue.serverTimestamp(),
      });
      systemEvent = {
        eventType: 'participants_removed',
        content: 'Member removed from group',
        eventData: { removedBy: uid, removedUsers: [targetUid] },
      };
    } else if (action === 'assignRole') {
      if (!['owner', 'admin', 'moderator', 'member'].includes(role)) {
        throw new functions.https.HttpsError('invalid-argument', 'Valid role required.');
      }
      if (!targetRole) throw new functions.https.HttpsError('not-found', 'Target user is not in this group.');
      if (actorRole !== 'owner' && (role === 'owner' || role === 'admin' || targetRank >= actorRank)) {
        throw new functions.https.HttpsError('permission-denied', 'Only the group owner can promote/demote admins or transfer ownership.');
      }
      const patch = {
        [`roles.${targetUid}`]: role,
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (role === 'owner') {
        patch.ownerId = targetUid;
        patch[`roles.${uid}`] = 'admin';
        patch.admins = FieldValue.arrayUnion(targetUid, uid);
        patch.moderators = FieldValue.arrayRemove(targetUid);
      } else if (role === 'admin') {
        patch.admins = FieldValue.arrayUnion(targetUid);
        patch.moderators = FieldValue.arrayRemove(targetUid);
      } else if (role === 'moderator') {
        patch.admins = FieldValue.arrayRemove(targetUid);
        patch.moderators = FieldValue.arrayUnion(targetUid);
      } else {
        patch.admins = FieldValue.arrayRemove(targetUid);
        patch.moderators = FieldValue.arrayRemove(targetUid);
      }
      tx.update(convRef, patch);
      systemEvent = {
        eventType: role === 'owner' ? 'admin_transferred' : 'role_changed',
        content: role === 'owner' ? 'Group ownership transferred' : `Member role updated to ${role}`,
        eventData: role === 'owner'
          ? { from: uid, to: targetUid }
          : { changedBy: uid, targetUser: targetUid, newRole: role },
      };
    } else if (action === 'toggleMuteMember') {
      if (actorRank < 2 || actorRank <= targetRank) {
        throw new functions.https.HttpsError('permission-denied', 'Insufficient rank to mute/unmute this member.');
      }
      const currentlyMuted = (conv.mutedMembers || []).includes(targetUid) || (conv.silencedBy || []).includes(targetUid);
      const shouldMute = muted !== null ? Boolean(muted) : !currentlyMuted;
      tx.update(convRef, {
        mutedMembers: shouldMute ? FieldValue.arrayUnion(targetUid) : FieldValue.arrayRemove(targetUid),
        silencedBy: shouldMute ? FieldValue.arrayUnion(targetUid) : FieldValue.arrayRemove(targetUid),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    if (systemEvent) {
      const sysRef = convRef.collection('messages').doc();
      tx.set(sysRef, {
        id: sysRef.id,
        conversationId,
        type: 'system',
        senderId: 'system',
        senderName: 'System',
        content: systemEvent.content,
        eventType: systemEvent.eventType,
        eventData: systemEvent.eventData,
        isSystem: true,
        isDeleted: false,
        deletedFor: [],
        readBy: [],
        deliveredTo: [],
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  });

  return { success: true, conversationId, action, targetUserId: targetUid };
});

exports.updateGroupSettings = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateGroupSettings', 25, 60000);

  const { conversationId, name, description, photoURL, settings } = data || {};
  if (!conversationId) throw new functions.https.HttpsError('invalid-argument', 'conversationId is required.');

  const convRef = db.collection('conversations').doc(conversationId);
  const convSnap = await convRef.get();
  if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
  const conv = convSnap.data();

  const role = resolveGroupRole(conv, uid);
  const rank = GROUP_ROLE_RANK[role] || 0;
  const editPolicy = normalizeGroupPolicy(conv.settings?.whoCanEditInfo, ['everyone', 'moderators', 'admins'], 'admins');
  const minEditRank = editPolicy === 'everyone' ? 1 : editPolicy === 'moderators' ? 2 : 3;

  const hasInfoChange = typeof name === 'string' || typeof description === 'string' || typeof photoURL === 'string';
  if (hasInfoChange && rank < minEditRank) {
    throw new functions.https.HttpsError('permission-denied', 'Insufficient permissions to edit group info.');
  }

  const patch = { updatedAt: FieldValue.serverTimestamp() };
  const changedFields = [];
  if (typeof name === 'string' && name.trim()) {
    patch.name = name.trim().slice(0, 80);
    changedFields.push('name');
  }
  if (typeof description === 'string') {
    patch.description = description.trim().slice(0, 500);
    changedFields.push('description');
  }
  if (typeof photoURL === 'string') {
    patch.photoURL = photoURL.trim().slice(0, 500) || null;
    changedFields.push('photoURL');
  }

  if (settings && typeof settings === 'object') {
    if (rank < 3) {
      throw new functions.https.HttpsError('permission-denied', 'Only group owners or admins can change group permissions.');
    }
    const existing = conv.settings || {};
    patch.settings = {
      whoCanSend: normalizeGroupPolicy(settings.whoCanSend, ['everyone', 'moderators', 'admins'], existing.whoCanSend || 'everyone'),
      whoCanInvite: normalizeGroupPolicy(settings.whoCanInvite, ['everyone', 'moderators', 'admins'], existing.whoCanInvite || 'moderators'),
      whoCanEditInfo: normalizeGroupPolicy(settings.whoCanEditInfo, ['everyone', 'moderators', 'admins'], existing.whoCanEditInfo || 'admins'),
      whoCanModerate: normalizeGroupPolicy(settings.whoCanModerate, ['moderators', 'admins'], existing.whoCanModerate || 'moderators'),
      whoCanPin: normalizeGroupPolicy(settings.whoCanPin, ['everyone', 'moderators', 'admins'], existing.whoCanPin || 'moderators'),
      approvalRequired: typeof settings.approvalRequired === 'boolean' ? settings.approvalRequired : Boolean(existing.approvalRequired),
    };
  }

  await convRef.update(patch);
  if (changedFields.includes('name') || changedFields.includes('photoURL')) {
    const sysRef = convRef.collection('messages').doc();
    await sysRef.set({
      id: sysRef.id,
      conversationId,
      type: 'system',
      senderId: 'system',
      senderName: 'System',
      content: 'Group info updated',
      eventType: 'group_info_updated',
      eventData: { updatedBy: uid, changes: changedFields },
      isSystem: true,
      isDeleted: false,
      deletedFor: [],
      readBy: [],
      deliveredTo: [],
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  return { success: true, conversationId };
});

exports.createGroupInvite = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createGroupInvite', 15, 60000);

  const { conversationId, expiresInHours = 168, maxUses = 50 } = data || {};
  if (!conversationId) throw new functions.https.HttpsError('invalid-argument', 'conversationId is required.');

  const convSnap = await db.collection('conversations').doc(conversationId).get();
  if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
  const conv = convSnap.data();

  const role = resolveGroupRole(conv, uid);
  const rank = GROUP_ROLE_RANK[role] || 0;
  const invitePolicy = conv.settings?.whoCanInvite || 'moderators';
  const minRank = invitePolicy === 'everyone' ? 1 : invitePolicy === 'admins' ? 3 : 2;
  if (rank < minRank) {
    throw new functions.https.HttpsError('permission-denied', 'You do not have permission to generate group invite links.');
  }

  const clampedHours = Math.min(Math.max(1, Number(expiresInHours) || 168), 24 * 30);
  const clampedUses = maxUses === null ? null : Math.min(Math.max(1, Number(maxUses) || 50), 5000);
  const inviteCode = crypto.randomBytes(12).toString('base64url');

  const inviteDoc = {
    conversationId,
    createdBy: uid,
    uses: 0,
    maxUses: clampedUses,
    revoked: false,
    expiresAt: Timestamp.fromMillis(Date.now() + clampedHours * 3600 * 1000),
    createdAt: FieldValue.serverTimestamp(),
  };

  await db.collection('group_invites').doc(inviteCode).set(inviteDoc);
  return {
    success: true,
    inviteId: inviteCode,
    maxUses: clampedUses,
    expiresAt: inviteDoc.expiresAt.toDate().toISOString(),
  };
});

exports.revokeGroupInvite = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'revokeGroupInvite', 20, 60000);

  const { inviteId } = data || {};
  if (!inviteId) throw new functions.https.HttpsError('invalid-argument', 'inviteId is required.');

  const inviteRef = db.collection('group_invites').doc(inviteId);
  const inviteSnap = await inviteRef.get();
  if (!inviteSnap.exists) throw new functions.https.HttpsError('not-found', 'Invite not found.');
  const invite = inviteSnap.data();

  const convSnap = await db.collection('conversations').doc(invite.conversationId).get();
  const conv = convSnap.exists ? convSnap.data() : {};
  const rank = GROUP_ROLE_RANK[resolveGroupRole(conv, uid)] || 0;
  if (invite.createdBy !== uid && rank < 2) {
    throw new functions.https.HttpsError('permission-denied', 'Only the creator or a group moderator/admin can revoke this invite.');
  }

  await inviteRef.update({
    revoked: true,
    revokedBy: uid,
    revokedAt: FieldValue.serverTimestamp(),
  });
  return { success: true, inviteId };
});

// Requesting to join a group. The client cannot write `participants` or a
// `joinRequests` entry itself (the `conversations` update rule requires the
// caller to already be a participant), so an approval-required group could not
// be joined at all. The canonical shape is the top-level `joinRequests` map and
// `settings.approvalRequired`, written by the group creation callable.
exports.requestGroupJoin = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'requestGroupJoin', 20, 60000);

  const { conversationId } = data || {};
  if (!conversationId || typeof conversationId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'conversationId is required.');
  }

  const convRef = db.collection('conversations').doc(conversationId);
  let outcome = null;
  let reviewers = [];

  await db.runTransaction(async (tx) => {
    const convSnap = await tx.get(convRef);
    if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
    const conv = convSnap.data();
    if (conv.type !== 'group') {
      throw new functions.https.HttpsError('failed-precondition', 'Not a group conversation.');
    }
    if (conv.isActive === false) {
      throw new functions.https.HttpsError('failed-precondition', 'This group is no longer active.');
    }

    const participants = Array.isArray(conv.participants) ? conv.participants : [];
    if (participants.includes(uid)) {
      outcome = { alreadyMember: true, pendingApproval: false, alreadyRequested: false };
      return;
    }
    if (participants.length >= GROUP_MAX_PARTICIPANTS) {
      throw new functions.https.HttpsError('resource-exhausted', 'This group is full.');
    }
    if (conv.joinRequests?.[uid]?.status === 'pending') {
      outcome = { alreadyMember: false, pendingApproval: true, alreadyRequested: true };
      return;
    }

    const ownerUid = conv.ownerId || conv.createdBy;
    if (ownerUid && ownerUid !== uid) {
      if (await isPairBlocked(uid, ownerUid, tx)) {
        throw new functions.https.HttpsError('permission-denied', 'Cannot join a group hosted by a blocked account.');
      }
    }

    const now = FieldValue.serverTimestamp();
    if (conv.settings?.approvalRequired === true) {
      if (Object.keys(conv.joinRequests || {}).length >= MAX_PENDING_JOIN_REQUESTS) {
        throw new functions.https.HttpsError('resource-exhausted', 'The join-request queue for this group is full.');
      }
      tx.update(convRef, {
        [`joinRequests.${uid}`]: { userId: uid, status: 'pending', requestedAt: now },
        updatedAt: now,
      });
      const roleReviewers = Object.entries(conv.roles || {})
        .filter(([, role]) => role === 'admin' || role === 'moderator')
        .map(([id]) => id);
      reviewers = [...new Set([
        ...(conv.ownerId ? [conv.ownerId] : []),
        ...(conv.createdBy ? [conv.createdBy] : []),
        ...(Array.isArray(conv.admins) ? conv.admins : []),
        ...(Array.isArray(conv.moderators) ? conv.moderators : []),
        ...roleReviewers,
      ])].filter((id) => id && id !== uid);
      outcome = { alreadyMember: false, pendingApproval: true, alreadyRequested: false };
      return;
    }

    tx.update(convRef, {
      participants: FieldValue.arrayUnion(uid),
      hiddenFor: FieldValue.arrayRemove(uid),
      [`roles.${uid}`]: 'member',
      participantCount: FieldValue.increment(1),
      updatedAt: now,
    });
    outcome = { alreadyMember: false, pendingApproval: false, alreadyRequested: false };
  });

  if (outcome?.pendingApproval && !outcome.alreadyRequested && reviewers.length) {
    let senderName = `user ${String(uid).slice(0, 6)}`;
    try {
      const profile = await db.collection('users').doc(uid).get();
      senderName = profile.data()?.displayName || profile.data()?.username || senderName;
    } catch (err) {
      log('WARN', 'requestGroupJoin sender name lookup failed', { error: err.message });
    }
    await Promise.all(reviewers.map(async (reviewerId) => {
      const actionUrl = `/messages/${conversationId}/info`;
      await writeNotification(reviewerId, {
        type: 'group_join_request',
        title: 'New request to join a group',
        message: `${senderName} wants to join the group`,
        senderId: uid,
        senderName,
        // Reviewers act from GroupInfoScreen, not the chat thread.
        actionUrl,
        metadata: { conversationId, event: 'join_request' },
      }).catch((err) => log('WARN', 'join request notification failed', { reviewerId, error: err.message }));
      await enqueuePush(reviewerId, {
        type: 'group_join_request',
        senderId: uid,
        title: 'New request to join a group',
        body: `${senderName} wants to join the group`,
        conversationId,
        clickAction: actionUrl,
        data: { conversationId, senderId: uid },
      }).catch((err) => log('WARN', 'join request push failed', { reviewerId, error: err.message }));
    }));
  }

  return { success: true, conversationId, ...outcome };
});

exports.respondGroupJoinRequest = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'respondGroupJoinRequest', 30, 60000);

  const { conversationId, requesterId, decision } = data || {};
  if (!conversationId || !requesterId || !['approve', 'reject'].includes(decision)) {
    throw new functions.https.HttpsError('invalid-argument', 'conversationId, requesterId, and decision (approve|reject) required.');
  }

  const convRef = db.collection('conversations').doc(conversationId);
  await db.runTransaction(async (tx) => {
    const convSnap = await tx.get(convRef);
    if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
    const conv = convSnap.data();
    const rank = GROUP_ROLE_RANK[resolveGroupRole(conv, uid)] || 0;
    if (rank < 2) {
      throw new functions.https.HttpsError('permission-denied', 'Moderator or admin permission required to review join requests.');
    }

    const pending = conv.joinRequests?.[requesterId];
    if (!pending || pending.status !== 'pending') {
      throw new functions.https.HttpsError('failed-precondition', 'No pending join request for this user.');
    }

    const patch = {
      [`joinRequests.${requesterId}`]: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (decision === 'approve' && !(conv.participants || []).includes(requesterId)) {
      if ((conv.participants || []).length >= GROUP_MAX_PARTICIPANTS) {
        throw new functions.https.HttpsError('resource-exhausted', 'This group is full.');
      }
      patch.participants = FieldValue.arrayUnion(requesterId);
      patch.hiddenFor = FieldValue.arrayRemove(requesterId);
      patch[`roles.${requesterId}`] = 'member';
      patch.participantCount = FieldValue.increment(1);
    }

    tx.update(convRef, patch);
  });

  let reviewerName = null;
  try {
    const reviewerSnap = await db.collection('users').doc(uid).get();
    reviewerName = reviewerSnap.data()?.displayName || reviewerSnap.data()?.username || null;
  } catch (err) {
    log('WARN', 'Join reviewer name lookup failed', { reviewerId: uid, error: err.message });
  }
  const approved = decision === 'approve';
  await writeNotification(requesterId, {
    type: 'group_join_decision',
    title: approved ? 'Join request approved' : 'Join request declined',
    message: approved
      ? 'Your request to join the group has been approved.'
      : 'Your request to join the group was declined.',
    senderId: uid,
    senderName: reviewerName,
    // A declined requester is not a participant, so the conversation URL would
    // be a dead tap. Send them back to the requests surface instead.
    actionUrl: approved ? `/messages/${conversationId}` : '/messages',
    metadata: { conversationId },
  }).catch((err) => log('WARN', 'Join decision notification failed', { requesterId, error: err.message }));

  return { success: true, conversationId, requesterId, decision };
});

exports.sendMentionNotifications = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'sendMentionNotifications', 30, 60000);

  const { conversationId, messageId, mentionedUserIds = [] } = data || {};
  if (!conversationId || !messageId || !Array.isArray(mentionedUserIds) || mentionedUserIds.length === 0) {
    return { success: true, notified: 0 };
  }

  const convSnap = await db.collection('conversations').doc(conversationId).get();
  if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
  const conv = convSnap.data();
  const participants = Array.isArray(conv.participants) ? conv.participants : [];
  if (!participants.includes(uid)) {
    throw new functions.https.HttpsError('permission-denied', 'Not a participant in this conversation.');
  }

  // The caller names the recipients. Verify the message is real, was sent by
  // the caller, and actually carries the mentions before notifying anyone —
  // otherwise any participant could push-notify 15 members at will.
  const messageSnap = await db.collection('conversations').doc(conversationId)
    .collection('messages').doc(String(messageId)).get();
  if (!messageSnap.exists) throw new functions.https.HttpsError('not-found', 'Message not found.');
  const messageData = messageSnap.data() || {};
  if (messageData.senderId !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Only the sender can notify mentions.');
  }
  if (messageData.isDeleted === true) {
    throw new functions.https.HttpsError('failed-precondition', 'Message has been deleted.');
  }
  const messageMentions = Array.isArray(messageData.mentions) ? messageData.mentions : [];

  const senderInfo = await getUserDisplayInfo(uid);
  const mutedBy = Array.isArray(conv.mutedBy) ? conv.mutedBy : [];
  const targets = [...new Set(mentionedUserIds)]
    .filter((id) => messageMentions.includes(id))
    .filter((id) => id !== uid && participants.includes(id) && !mutedBy.includes(id))
    .slice(0, 15);

  let notified = 0;
  await Promise.allSettled(
    targets.map(async (targetId) => {
      if (await isPairBlocked(uid, targetId)) return;
      const settingsSnap = await db.collection('user_settings').doc(targetId).get();
      const prefs = settingsSnap.exists ? settingsSnap.data()?.notificationPreferences : null;
      if (prefs?.mentions === false) return;

      // Preview text comes from the stored message, never the caller's
      // `snippet`: a sender could otherwise push arbitrary text under the
      // platform's mention template.
      const storedText = String(messageData.text || messageData.content || '').trim();
      const mentionMessage = (storedText || 'Mentioned you in a group chat').slice(0, 120);
      await writeNotification(targetId, {
        type: 'mention',
        title: `${senderInfo.displayName} mentioned you`,
        message: mentionMessage,
        senderId: uid,
        senderName: senderInfo.displayName,
        actionUrl: `/messages/${conversationId}`,
        metadata: { conversationId, messageId: messageId || null },
      });
      // Mention targets are deliberately excluded from the normal message push,
      // so the mention itself must enqueue one or a quiet group leaves the
      // mentioned member with only an in-app row.
      await enqueuePush(targetId, {
        type: 'mention',
        senderId: uid,
        title: `${senderInfo.displayName} mentioned you`,
        body: mentionMessage,
        conversationId,
        clickAction: `/messages/${conversationId}`,
        data: { conversationId, messageId: messageId || null, senderId: uid },
      }).catch((err) => logger.warn('mention push enqueue failed', { targetId, error: err.message }));
      notified += 1;
    })
  );

  return { success: true, notified };
});

