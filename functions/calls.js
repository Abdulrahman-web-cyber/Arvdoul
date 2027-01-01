// functions/calls.js — server-authoritative voice & video call lifecycle + signaling state
//
// Enforces:
//   - mutual blocks (neither party can call the other)
//   - recipient `settings.privacy.whoCanCall` ('everyone' | 'friends' | 'followers' | 'none')
//   - participant limit (max 6 for group calls)
//   - deterministic 1:1 callId reuse when ringing or active, preserving N114 parity
//   - 12-state lifecycle state machine validation (`initiated` -> `ringing` -> `accepted` -> `connecting` -> `connected` <-> `reconnecting` -> `ended` + terminal states)
//   - honest STUN/TURN & SFU capability reporting (never fabricates TURN/SFU credentials)

const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { logger } = require('./logger');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext, getRuntimeConfig } = require('./auth');
const { writeNotification } = require('./notificationWriter');
const { enqueuePush } = require('./pushQueue');
const { buildTurnCredentials } = require('./turnCredentials');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

const MAX_GROUP_CALL_PARTICIPANTS = 6;
const RING_TIMEOUT_MS = 45000;

const VALID_TRANSITIONS = {
  initiated: new Set(['initiated', 'ringing', 'cancelled', 'failed']),
  ringing: new Set(['ringing', 'accepted', 'connected', 'active', 'rejected', 'missed', 'cancelled', 'timed_out', 'failed', 'ended']),
  accepted: new Set(['accepted', 'connecting', 'connected', 'active', 'ended', 'failed', 'cancelled']),
  connecting: new Set(['connecting', 'connected', 'active', 'reconnecting', 'ended', 'failed']),
  connected: new Set(['connected', 'active', 'reconnecting', 'ended', 'failed']),
  active: new Set(['active', 'accepted', 'connecting', 'connected', 'reconnecting', 'ended', 'failed']),
  reconnecting: new Set(['reconnecting', 'connected', 'ended', 'failed']),
  ended: new Set(['ended']),
  rejected: new Set(['rejected']),
  missed: new Set(['missed']),
  cancelled: new Set(['cancelled']),
  failed: new Set(['failed']),
  timed_out: new Set(['timed_out']),
};

const TERMINAL_STATES = new Set(['ended', 'rejected', 'missed', 'cancelled', 'failed', 'timed_out']);

function httpError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function formatCallDurationLabel(seconds) {
  const secs = Math.max(0, Math.round(Number(seconds) || 0));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

async function resolveCallConversationId(call) {
  if (call?.conversationId && typeof call.conversationId === 'string') {
    return call.conversationId;
  }
  const participants = Array.isArray(call?.participants) ? call.participants.filter(Boolean) : [];
  if (participants.length === 2) {
    const sorted = [...participants].sort();
    const directId = `direct_${sorted[0]}_${sorted[1]}`;
    const snap = await db.collection('conversations').doc(directId).get();
    if (snap.exists) return directId;
    const alt = await db.collection('conversations')
      .where('type', '==', 'direct')
      .where('participants', 'array-contains', participants[0])
      .limit(20)
      .get();
    for (const d of alt.docs) {
      const p = d.data()?.participants || [];
      if (p.length === 2 && p.includes(participants[1])) return d.id;
    }
  }
  return null;
}

async function recordCallLogMessage(callId, call, finalStatus, durationSeconds = 0) {
  if (!callId || !call) return;
  try {
    const convId = await resolveCallConversationId(call);
    if (!convId) return;

    const callType = call.callType === 'video' ? 'video' : 'audio';
    const typeLabel = callType === 'video' ? 'video call' : 'voice call';
    const secs = Math.max(0, Math.round(Number(durationSeconds || call.durationSeconds || 0)));
    let summaryText = `Missed ${typeLabel}`;
    if (finalStatus === 'ended' && secs > 0) {
      summaryText = `${callType === 'video' ? 'Video' : 'Voice'} call · ${formatCallDurationLabel(secs)}`;
    } else if (finalStatus === 'ended') {
      summaryText = `${callType === 'video' ? 'Video' : 'Voice'} call ended`;
    } else if (finalStatus === 'rejected') {
      summaryText = `Declined ${typeLabel}`;
    } else if (finalStatus === 'cancelled') {
      summaryText = `Cancelled ${typeLabel}`;
    }

    const msgId = `call_${callId}`;
    const msgRef = db.collection('conversations').doc(convId).collection('messages').doc(msgId);
    const callData = {
      callId,
      callType,
      status: finalStatus,
      durationSeconds: secs,
      callerId: call.callerId || null,
      calleeIds: Array.isArray(call.calleeIds) ? call.calleeIds : [],
    };

    const existing = await msgRef.get();
    if (existing.exists) {
      await msgRef.set({
        content: summaryText,
        callData,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return;
    }

    const batch = db.batch();
    batch.set(msgRef, {
      id: msgId,
      conversationId: convId,
      senderId: call.callerId || 'system',
      senderName: call.callerName || (call.callerId ? `user ${String(call.callerId).slice(0, 6)}` : null),
      type: 'call',
      content: summaryText,
      callData,
      readBy: call.callerId ? [call.callerId] : [],
      deliveredTo: [],
      isDeleted: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    batch.set(db.collection('last_messages').doc(convId), {
      messageId: msgId,
      text: summaryText,
      senderId: call.callerId || 'system',
      type: 'call',
      callData,
      timestamp: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    batch.set(db.collection('conversations').doc(convId), {
      lastMessage: {
        messageId: msgId,
        text: summaryText,
        senderId: call.callerId || 'system',
        type: 'call',
        callData,
        timestamp: FieldValue.serverTimestamp(),
      },
      lastActivity: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    await batch.commit();
  } catch (err) {
    logger.warn('recordCallLogMessage failed', { callId, finalStatus, error: err.message });
  }
}

async function sendMissedCallNotifications(callId, call) {
  const callees = Array.isArray(call?.calleeIds) ? call.calleeIds : [];
  if (callees.length === 0) return;
  const callTypeLabel = call.callType === 'video' ? 'video' : 'voice';
  const callerLabel = call.callerName || (call.callerId ? `user ${String(call.callerId).slice(0, 6)}` : 'A member');
  const targetConvId = call.conversationId || callId;
  await Promise.allSettled(
    callees.flatMap((calleeId) => [
      writeNotification(calleeId, {
        // Deterministic: respondToCall, the scheduled sweeper and the durable
        // outbox can all report the same timeout. A random id made each report
        // a second inbox row and a second unread bump.
        id: `missed_call_${callId}_${calleeId}`,
        type: 'missed_call',
        title: 'Missed call',
        message: `You missed a ${callTypeLabel} call from ${callerLabel}`,
        senderId: call.callerId,
        senderName: callerLabel,
        actionUrl: `/messages/${targetConvId}`,
        metadata: {
          callId,
          conversationId: targetConvId,
          callType: call.callType || 'audio',
        },
      }).catch((err) => logger.warn('missed_call notification failed', { calleeId, error: err.message })),
      enqueuePush(calleeId, {
        title: 'Missed call',
        body: `${callerLabel} tried to ${callTypeLabel === 'video' ? 'video call' : 'call'} you`,
        type: 'missed_call',
        priority: 'high',
        senderId: call.callerId,
        conversationId: targetConvId,
        clickAction: `/messages/${targetConvId}`,
        data: {
          senderId: call.callerId,
          callId,
          conversationId: targetConvId,
          callType: call.callType || 'audio',
        },
      }).catch((err) => logger.warn('missed_call push enqueue failed', { calleeId, error: err.message })),
    ])
  );
}

function getIceConfiguration(uid = null) {
  const turnUrlsRaw = getRuntimeConfig('TURN_URLS', 'webrtc.turn_urls');
  const turnSecret = getRuntimeConfig('TURN_STATIC_AUTH_SECRET', 'webrtc.turn_static_auth_secret');
  const sfuEndpoint = getRuntimeConfig('SFU_ENDPOINT', 'webrtc.sfu_endpoint');

  const iceServers = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];

  const turn = buildTurnCredentials({ urls: turnUrlsRaw, secret: turnSecret, uid });
  if (turn) {
    iceServers.push({ urls: turn.urls, username: turn.username, credential: turn.credential });
  }

  return {
    iceServers,
    turnConfigured: Boolean(turn),
    turnExpiresAt: turn ? turn.expiresAt : null,
    sfuConfigured: Boolean(sfuEndpoint),
    sfuEndpoint: sfuEndpoint ? String(sfuEndpoint) : null,
  };
}

async function isMutuallyBlocked(uidA, uidB) {
  // Actor-field queries, not canonical ids: a legacy block row can carry an
  // arbitrary document id (N842), and a missed block would allow the call.
  const [ab, ba] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', uidA).where('blockedId', '==', uidB).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', uidB).where('blockedId', '==', uidA).limit(1).get(),
  ]);
  return !ab.empty || !ba.empty;
}

async function canCallerReachRecipient(callerId, recipientId) {
  if (callerId === recipientId) return { allowed: true };
  if (await isMutuallyBlocked(callerId, recipientId)) {
    return { allowed: false, code: 'permission-denied', reason: 'Calls are unavailable between blocked accounts.' };
  }

  const targetSnap = await db.collection('users').doc(recipientId).get();
  if (!targetSnap.exists) {
    return { allowed: false, code: 'not-found', reason: 'Recipient account not found.' };
  }
  const targetData = targetSnap.data() || {};
  const whoCanCall = targetData?.settings?.privacy?.whoCanCall || 'everyone';

  if (whoCanCall === 'none') {
    return { allowed: false, code: 'permission-denied', reason: 'Recipient has disabled incoming calls.' };
  }
  if (whoCanCall === 'friends') {
    const [f1, f2] = await Promise.all([
      db.collection('follows').where('followerId', '==', callerId).where('followingId', '==', recipientId).limit(1).get(),
      db.collection('follows').where('followerId', '==', recipientId).where('followingId', '==', callerId).limit(1).get(),
    ]);
    if (f1.empty || f2.empty) {
      return { allowed: false, code: 'permission-denied', reason: 'Recipient only accepts calls from friends.' };
    }
  } else if (whoCanCall === 'followers') {
    // 'Followers' means the caller follows the recipient (the caller is one of
    // the recipient's followers). The reverse edge would let accounts the
    // recipient follows call them while denying their actual followers.
    const f1 = await db.collection('follows')
      .where('followerId', '==', callerId)
      .where('followingId', '==', recipientId)
      .limit(1)
      .get();
    if (f1.empty) {
      return { allowed: false, code: 'permission-denied', reason: 'Recipient only accepts calls from followers.' };
    }
  }
  return { allowed: true };
}

function serializeCallForClient(id, data = {}) {
  return {
    ...data,
    id,
    initiatedAt: toIsoSafe(data.initiatedAt),
    acceptedAt: toIsoSafe(data.acceptedAt),
    connectedAt: toIsoSafe(data.connectedAt),
    endedAt: toIsoSafe(data.endedAt),
    expiresAt: toIsoSafe(data.expiresAt),
    createdAt: toIsoSafe(data.createdAt),
    updatedAt: toIsoSafe(data.updatedAt),
  };
}

async function safeRateLimit(uid, action, maxOps, windowMs) {
  try {
    await checkRateLimit(uid, action, maxOps, windowMs);
  } catch (rlErr) {
    if (rlErr instanceof functions.https.HttpsError && rlErr.code === 'resource-exhausted') {
      throw rlErr;
    }
    logger.warn(`[calls] checkRateLimit non-fatal failure in ${action}`, { error: rlErr?.message });
  }
}

exports.initiateCall = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
  const uid = getUserIdFromContext(context);
  await safeRateLimit(uid, 'initiateCall', 10, 60000);

  const { conversationId = null, recipientIds = [], callType = 'audio', callId: requestedCallId = null } = data || {};
  if (!['audio', 'video'].includes(callType)) {
    throw httpError('invalid-argument', 'callType must be audio or video.');
  }

  let participants = [];
  let conv = null;
  if (conversationId && typeof conversationId === 'string') {
    const convSnap = await db.collection('conversations').doc(conversationId).get();
    if (!convSnap.exists) {
      throw httpError('not-found', 'Conversation not found.');
    }
    conv = convSnap.data();
    if (!(conv.participants || []).includes(uid)) {
      throw httpError('permission-denied', 'You are not a participant in this conversation.');
    }
    participants = [...new Set([uid, ...(conv.participants || [])])];
  } else if (Array.isArray(recipientIds) && recipientIds.length > 0) {
    participants = [...new Set([uid, ...recipientIds.filter((id) => typeof id === 'string' && id.trim())])];
  } else {
    throw httpError('invalid-argument', 'conversationId or recipientIds is required.');
  }

  if (participants.length < 2) {
    throw httpError('invalid-argument', 'At least one other participant is required.');
  }
  if (participants.length > MAX_GROUP_CALL_PARTICIPANTS) {
    throw httpError('failed-precondition', `Calls support up to ${MAX_GROUP_CALL_PARTICIPANTS} participants.`);
  }

  const callees = participants.filter((id) => id !== uid);
  for (const calleeId of callees) {
    const check = await canCallerReachRecipient(uid, calleeId);
    if (!check.allowed) {
      throw httpError(check.code || 'permission-denied', check.reason);
    }
  }

  const isGroup = Boolean(conv?.type === 'group' || participants.length > 2);
  const callerSnap = await db.collection('users').doc(uid).get();
  const callerData = callerSnap.exists ? callerSnap.data() : {};
  const callerName = callerData.displayName || callerData.username || `user ${String(uid).slice(0, 6)}`;
  const iceConfig = getIceConfiguration(uid);

  const sameAttempt = (existing) => {
    if (!existing || TERMINAL_STATES.has(existing.status)) return false;
    if (existing.callerId !== uid) return false;
    if (!(existing.expiresAt?.toMillis?.() > Date.now())) return false;
    const existingParticipants = Array.isArray(existing.participants) ? existing.participants : [];
    if (existingParticipants.length !== participants.length) return false;
    if (!participants.every((id) => existingParticipants.includes(id))) return false;
    if (Boolean(existing.isGroup) !== isGroup) return false;
    return (existing.conversationId || null) === (conversationId || null);
  };

  const requested = typeof requestedCallId === 'string' && requestedCallId.trim()
    ? requestedCallId.trim()
    : null;
  if (requested) {
    const requestedSnap = await db.collection('calls').doc(requested).get();
    if (requestedSnap.exists && sameAttempt(requestedSnap.data())) {
      return {
        success: true,
        reused: true,
        call: serializeCallForClient(requested, requestedSnap.data()),
        ...iceConfig,
      };
    }
  }

  // Reuse only a live ring for this exact pair/conversation. A per-attempt id
  // preserves prior call history; reusing the deterministic pair id used to
  // overwrite the previous call document and its call-log message.
  if (!isGroup && !requested) {
    let liveDocs = [];
    try {
      const liveSnap = await db.collection('calls')
        .where('participants', 'array-contains', uid)
        .where('status', '==', 'ringing')
        .limit(10)
        .get();
      liveDocs = liveSnap.docs;
    } catch (idxErr) {
      const msg = String(idxErr?.message || '').toLowerCase();
      const code = String(idxErr?.code || '').toLowerCase();
      if (code.includes('failed-precondition') || code.includes('failed_precondition') || idxErr?.code === 9 || msg.includes('index')) {
        const fbSnap = await db.collection('calls')
          .where('participants', 'array-contains', uid)
          .limit(20)
          .get();
        liveDocs = fbSnap.docs.filter((docSnap) => docSnap.data()?.status === 'ringing');
      } else {
        throw idxErr;
      }
    }
    const live = liveDocs.find((docSnap) => sameAttempt(docSnap.data()));
    if (live) {
      return {
        success: true,
        reused: true,
        call: serializeCallForClient(live.id, live.data()),
        ...iceConfig,
      };
    }
  }

  const callRef = db.collection('calls').doc();

  const nowMs = Date.now();
  const expiresAt = admin.firestore.Timestamp.fromMillis(nowMs + RING_TIMEOUT_MS);
  const callDoc = {
    id: callRef.id,
    conversationId: conversationId || null,
    callerId: uid,
    callerName,
    callerPhoto: callerData.photoURL || null,
    calleeIds: callees,
    participants,
    acceptedBy: [uid],
    callType,
    isGroup,
    status: 'ringing',
    ringTimeoutMs: RING_TIMEOUT_MS,
    initiatedAt: FieldValue.serverTimestamp(),
    expiresAt,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    endedAt: null,
    durationSeconds: 0,
    turnConfigured: iceConfig.turnConfigured,
    sfuConfigured: iceConfig.sfuConfigured,
  };

  await callRef.set(callDoc);

  // Dispatch incoming call alerts (honoring user notification category opt-outs inside notifications/prefs)
  // One batched read for the callees' notification preferences (a group call
  // used to issue one `get` per participant before ringing anyone).
  const prefsByCallee = new Map();
  try {
    const snaps = await db.getAll(...callees.map((id) => db.collection('user_settings').doc(id)));
    snaps.forEach((snap) => { if (snap?.exists) prefsByCallee.set(snap.id, snap.data()?.notificationPreferences || null); });
  } catch (err) {
    logger.warn('call preference batch read failed', { error: err.message });
  }

  await Promise.allSettled(
    callees.map(async (calleeId) => {
      const prefs = prefsByCallee.get(calleeId) || null;
      if (prefs?.callNotifications === false) return;

      const callTargetUrl = `/call/${conversationId || callRef.id}?incoming=1&callId=${encodeURIComponent(callRef.id)}&type=${encodeURIComponent(callType)}`;

      await writeNotification(calleeId, {
        type: 'incoming_call',
        title: `Incoming ${callType} call`,
        message: `${callerName} is calling you`,
        senderId: uid,
        senderName: callerName,
        actionUrl: callTargetUrl,
        metadata: {
          callId: callRef.id,
          conversationId: conversationId || callRef.id,
          callType,
          clickAction: callTargetUrl,
        },
      }).catch((err) => logger.warn('incoming_call notification write failed', { calleeId, error: err.message }));

      if (prefs?.push !== false) {
        await enqueuePush(calleeId, {
          title: `Incoming ${callType} call`,
          body: `${callerName} is calling you`,
          type: 'incoming_call',
          priority: 'high',
          senderId: uid,
          conversationId: conversationId || callRef.id,
          clickAction: callTargetUrl,
          data: { senderId: uid, callId: callRef.id, conversationId: conversationId || callRef.id, callType },
        }).catch((err) => logger.warn('incoming_call push enqueue failed', { calleeId, error: err.message }));
      }
    })
  );

  return {
    success: true,
    reused: false,
    call: {
      ...callDoc,
      initiatedAt: new Date(nowMs).toISOString(),
      createdAt: new Date(nowMs).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + RING_TIMEOUT_MS).toISOString(),
    },
    ...iceConfig,
  };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[calls] initiateCall failed', { error: err?.message || String(err) });
    throw httpError('unavailable', 'Could not start the call right now. Please try again.');
  }
});

exports.respondToCall = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
  const uid = getUserIdFromContext(context);
  await safeRateLimit(uid, 'respondToCall', 30, 60000);

  const { callId, action } = data || {};
  const allowedActions = ['accept', 'reject', 'cancel', 'miss', 'timeout'];
  if (!callId || typeof callId !== 'string' || !allowedActions.includes(action)) {
    throw httpError('invalid-argument', 'callId and valid action (accept|reject|cancel|miss|timeout) required.');
  }

  const statusMap = {
    accept: 'accepted',
    reject: 'rejected',
    cancel: 'cancelled',
    miss: 'missed',
    timeout: 'timed_out',
  };
  const nextStatus = statusMap[action];
  const callRef = db.collection('calls').doc(callId);

  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(callRef);
    if (!snap.exists) {
      throw httpError('not-found', 'Call session not found.');
    }
    const call = snap.data();
    const participants = Array.isArray(call.participants) ? call.participants : [];
    const calleeIds = Array.isArray(call.calleeIds) ? call.calleeIds : [];
    if (!participants.includes(uid)) {
      throw httpError('permission-denied', 'You are not a participant in this call.');
    }
    if ((action === 'accept' || action === 'reject') && !calleeIds.includes(uid)) {
      throw httpError('permission-denied', 'Only a callee can accept or reject this call.');
    }
    if (action === 'cancel' && call.callerId !== uid) {
      throw httpError('permission-denied', 'Only the caller can cancel a ringing call.');
    }
    if (action === 'miss' && !calleeIds.includes(uid)) {
      throw httpError('permission-denied', 'Only a callee can mark this call missed.');
    }
    if (action === 'timeout') {
      if (call.callerId !== uid) {
        throw httpError('permission-denied', 'Only the caller can time out this call.');
      }
      // A caller must not be able to declare "no answer" before the ring
      // deadline; otherwise they can mint missed-call notifications at will.
      const expiresAtMs = call.expiresAt?.toMillis?.();
      if (!expiresAtMs || expiresAtMs > Date.now() + 5000) {
        throw httpError('failed-precondition', 'This call has not reached its ring deadline yet.');
      }
    }

    const currentStatus = call.status || 'ringing';
    if (!VALID_TRANSITIONS[currentStatus]?.has(nextStatus)) {
      throw httpError('failed-precondition', `Invalid call transition from ${currentStatus} to ${nextStatus}.`);
    }
    if (action === 'accept' && call.expiresAt?.toMillis?.() && call.expiresAt.toMillis() < Date.now()) {
      tx.update(callRef, {
        status: 'timed_out',
        endedAt: FieldValue.serverTimestamp(),
        endedBy: 'system',
        endReason: 'ring_timeout',
        updatedAt: FieldValue.serverTimestamp(),
      });
      // Returning (not throwing) commits the timeout write; a throw would roll
      // the transaction back and leave the caller ringing.
      return { call, nextStatus: 'timed_out', expired: true };
    }

    const patch = {
      status: nextStatus,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (action === 'accept') {
      patch.acceptedAt = FieldValue.serverTimestamp();
      patch.acceptedBy = FieldValue.arrayUnion(uid);
    } else {
      patch.endedAt = FieldValue.serverTimestamp();
      patch.endedBy = uid;
    }
    tx.update(callRef, patch);
    return { call, nextStatus };
  });

  // An accept that arrived after `expiresAt` committed `timed_out`; record the
  // timeout once and return. Running the generic terminal branch first wrote a
  // second call-log message and a second missed-call notification.
  if (outcome.expired) {
    await recordCallLogMessage(callId, outcome.call, 'timed_out', 0);
    await sendMissedCallNotifications(callId, outcome.call);
    return { success: false, expired: true, callId, status: outcome.nextStatus, ...getIceConfiguration(uid) };
  }

  if (['rejected', 'missed', 'cancelled', 'timed_out'].includes(outcome.nextStatus)) {
    await recordCallLogMessage(callId, outcome.call, outcome.nextStatus, outcome.call.durationSeconds || 0);
  }

  if (outcome.nextStatus === 'missed' || outcome.nextStatus === 'timed_out') {
    await sendMissedCallNotifications(callId, outcome.call);
  }

  return { success: true, callId, status: outcome.nextStatus, ...getIceConfiguration(uid) };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[calls] respondToCall failed', { error: err?.message || String(err) });
    throw httpError('unavailable', 'Could not update call status right now. Please try again.');
  }
});

/**
 * Ring timeout sweeper. `initiateCall` stamps `expiresAt` (45 s) and the
 * `timeout` action exists on `respondToCall`, but nothing ever fired it: a
 * call nobody answered stayed `ringing` forever, so the callee's incoming-call
 * banner kept ringing on every app open, no `missed_call` record was written,
 * and dead `calls` documents accumulated. Bounded (200/minute) so a backlog
 * drains over successive runs instead of one unbounded scan.
 */
exports.expireStaleCalls = functions.pubsub.schedule('every 1 minutes').onRun(async () => {
  const now = admin.firestore.Timestamp.now();
  const stale = await db.collection('calls')
    .where('status', 'in', ['initiated', 'ringing'])
    .where('expiresAt', '<=', now)
    .limit(200)
    .get();

  if (stale.empty) return { expired: 0 };

  let expired = 0;
  for (const docSnap of stale.docs) {
    try {
      const transitioned = await db.runTransaction(async (tx) => {
        const fresh = await tx.get(docSnap.ref);
        if (!fresh.exists) return null;
        const current = fresh.data();
        if (current.status !== 'initiated' && current.status !== 'ringing') return null;
        // A connected call may still be marked ringing if the callee's accept
        // write was rejected; never turn an in-progress call into a missed one.
        if (current.connectedAt) return null;
        tx.update(docSnap.ref, {
          status: 'timed_out',
          endedAt: FieldValue.serverTimestamp(),
          endedBy: 'system',
          endReason: 'ring_timeout',
          updatedAt: FieldValue.serverTimestamp(),
        });
        return current;
      });
      if (!transitioned) continue;
      expired += 1;

      await recordCallLogMessage(docSnap.id, transitioned, 'timed_out', 0);
      await sendMissedCallNotifications(docSnap.id, transitioned);
    } catch (err) {
      logger.warn('expireStaleCalls transition failed', { callId: docSnap.id, error: err.message });
    }
  }

  logger.info('expireStaleCalls swept', { expired });
  return { expired };
});

exports.updateCallSessionState = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
  const uid = getUserIdFromContext(context);
  await safeRateLimit(uid, 'updateCallSessionState', 60, 60000);

  const { callId, state, reason = '' } = data || {};
  if (!callId || typeof callId !== 'string' || !VALID_TRANSITIONS[state]) {
    throw httpError('invalid-argument', 'Valid callId and target state are required.');
  }
  // This callable exists for the two states only the clients can observe:
  // WebRTC `connected` and the local `ended` teardown. Accept/reject/cancel/
  // miss/timeout go through `respondToCall`, which role-checks the actor and
  // enforces the ring deadline. Allowing them here bypassed both.
  if (state !== 'connected' && state !== 'ended') {
    throw httpError('permission-denied', 'Only connected/ended can be written through this callable.');
  }

  const callRef = db.collection('calls').doc(callId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(callRef);
    if (!snap.exists) {
      throw httpError('not-found', 'Call session not found.');
    }
    const call = snap.data();
    const participants = Array.isArray(call.participants) ? call.participants : [];
    if (!participants.includes(uid)) {
      throw httpError('permission-denied', 'You are not a participant in this call.');
    }

    const current = call.status || 'initiated';
    if (!VALID_TRANSITIONS[current]?.has(state)) {
      throw httpError('failed-precondition', `Transition ${current} -> ${state} is not permitted.`);
    }
    if (state === 'connected' && !['accepted', 'connecting', 'active'].includes(current)) {
      throw httpError('failed-precondition', 'A call can only connect after it was accepted.');
    }
    if (state === 'ended' && !['accepted', 'connecting', 'connected', 'active', 'reconnecting'].includes(current)) {
      throw httpError('failed-precondition', 'Use cancel/reject to end a call that never connected.');
    }

    const patch = {
      status: state,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (state === 'connected' && !call.connectedAt) {
      patch.connectedAt = FieldValue.serverTimestamp();
    }
    if (TERMINAL_STATES.has(state)) {
      patch.endedAt = FieldValue.serverTimestamp();
      patch.endedBy = uid;
      if (reason && typeof reason === 'string') {
        patch.endReason = reason.slice(0, 120);
      }
      const connectedMs = call.connectedAt?.toMillis?.() || 0;
      if (connectedMs > 0) {
        patch.durationSeconds = Math.max(0, Math.round((Date.now() - connectedMs) / 1000));
      }
    }
    tx.update(callRef, patch);
    return {
      status: state,
      durationSeconds: patch.durationSeconds ?? call.durationSeconds ?? 0,
      call,
    };
  });

  if (TERMINAL_STATES.has(result.status)) {
    await recordCallLogMessage(callId, result.call, result.status, result.durationSeconds);
  }

  return { success: true, callId, status: result.status, durationSeconds: result.durationSeconds };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[calls] updateCallSessionState failed', { error: err?.message || String(err) });
    throw httpError('unavailable', 'Could not update call state right now. Please try again.');
  }
});

function toIsoSafe(ts) {
  if (!ts) return null;
  try {
    if (typeof ts.toDate === 'function') {
      const d = ts.toDate();
      return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
    }
    if (typeof ts === 'object' && typeof ts.seconds === 'number') {
      return new Date(ts.seconds * 1000).toISOString();
    }
    if (typeof ts === 'number' || typeof ts === 'string') {
      const d = new Date(ts);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
  } catch { /* ignore invalid timestamps */ }
  return null;
}

function toMillisSafe(ts) {
  if (!ts) return 0;
  try {
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (typeof ts === 'object' && typeof ts.seconds === 'number') return ts.seconds * 1000;
    if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
    if (typeof ts === 'string') {
      const ms = new Date(ts).getTime();
      return Number.isFinite(ms) ? ms : 0;
    }
  } catch { /* ignore */ }
  return 0;
}

exports.getRoomIceConfiguration = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await safeRateLimit(uid, 'getRoomIceConfiguration', 30, 60000);
    return getIceConfiguration(uid);
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[calls] getRoomIceConfiguration failed', { error: err?.message || String(err) });
    throw httpError('unavailable', 'Could not load relay configuration right now.');
  }
});

exports.getCallHistory = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    try {
      await checkRateLimit(uid, 'getCallHistory', 30, 60000);
    } catch (rlErr) {
      if (rlErr instanceof functions.https.HttpsError && rlErr.code === 'resource-exhausted') {
        throw rlErr;
      }
      logger.warn('[calls] checkRateLimit non-fatal failure in getCallHistory', { error: rlErr?.message });
    }

    const requestedLimit = Math.min(Math.max(1, Number(data?.limit) || 25), 50);
    let docs = [];
    let usedFallback = false;
    try {
      const snap = await db.collection('calls')
        .where('participants', 'array-contains', uid)
        .orderBy('createdAt', 'desc')
        .limit(requestedLimit)
        .get();
      docs = snap.docs;
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      const code = String(err?.code || '').toLowerCase();
      const isIndexError =
        code.includes('failed-precondition') ||
        code.includes('failed_precondition') ||
        err?.code === 9 ||
        err?.code === '9' ||
        msg.includes('index') ||
        msg.includes('requires');
      if (!isIndexError) {
        throw err;
      }
      usedFallback = true;
      const fbSnap = await db.collection('calls')
        .where('participants', 'array-contains', uid)
        .limit(Math.min(requestedLimit * 3, 100))
        .get();
      docs = fbSnap.docs;
    }

    let calls = docs.map((docSnap) => {
      const d = docSnap.data() || {};
      return {
        id: docSnap.id,
        conversationId: d.conversationId || null,
        callerId: d.callerId || null,
        callerName: d.callerName || null,
        callerPhoto: d.callerPhoto || null,
        calleeIds: Array.isArray(d.calleeIds) ? d.calleeIds : [],
        participants: Array.isArray(d.participants) ? d.participants : [],
        callType: d.callType || 'audio',
        isGroup: Boolean(d.isGroup),
        status: d.status || 'ended',
        durationSeconds: Number(d.durationSeconds || 0),
        initiatedAt: toIsoSafe(d.initiatedAt),
        endedAt: toIsoSafe(d.endedAt),
        createdAt: toIsoSafe(d.createdAt),
        _sortMs: toMillisSafe(d.createdAt) || toMillisSafe(d.initiatedAt) || toMillisSafe(d.updatedAt) || 0,
      };
    });

    if (usedFallback) {
      calls.sort((a, b) => (b._sortMs || 0) - (a._sortMs || 0));
      if (calls.length > requestedLimit) calls = calls.slice(0, requestedLimit);
    }
    calls = calls.map(({ _sortMs, ...rest }) => rest);

    return { success: true, calls, ...getIceConfiguration(uid) };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    logger.error('[calls] getCallHistory failed', { error: err?.message || String(err) });
    throw httpError('unavailable', 'Unable to retrieve call history right now. Please try again.');
  }
});
