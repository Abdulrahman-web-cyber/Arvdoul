// functions/live.js — live-stream aggregate triggers.
//
// Viewer admission (`joinLiveStream`/`leaveLiveStream`) and chat
// (`sendLiveComment`) are server callables: they enforce visibility, blocks,
// the level-based concurrent-viewer ceiling and rate limits. `live_viewers` and
// `live_comments` are no longer client-writable.
//
// `stats.totalViewers` is the count of distinct viewers who ever joined the
// stream: it is incremented once when a viewer record is created (a re-join
// updates the existing record, so it is never double-counted) and never
// decremented on leave. The live "who is watching now" number is the
// server-maintained `live_streams/{id}.viewerCount`.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { callableOptions } = require('./callableOptions');
const { getUserIdFromContext } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const { LEVEL_GATES, getLiveViewerLimit } = require('./levelConfig.cjs');
const { awardXpSafe } = require('./xpAward');
const { writeNotification } = require('./notificationWriter');
const { enqueuePush } = require('./pushQueue');
const { logger } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();


const LIVE_CATEGORIES = new Set(['General', 'Music', 'Gaming', 'Talk & Q&A', 'Education', 'Creator', 'Lifestyle']);
const LIVE_COOLDOWN_MS = 5 * 60 * 1000;

function cleanLiveText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

async function _hasFollow(followerId, followingId) {
  const snap = await db.collection('follows')
    .where('followerId', '==', followerId)
    .where('followingId', '==', followingId)
    .limit(1)
    .get();
  return !snap.empty;
}

async function _hasBlock(a, b) {
  const [forward, reverse] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', a).where('blockedId', '==', b).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', b).where('blockedId', '==', a).limit(1).get(),
  ]);
  return !forward.empty || !reverse.empty;
}

/**
 * Resolve whether `viewerUid` may watch `stream`. The client applies the same
 * policy for UI, but a callable is the authority: a direct call must not join a
 * private/followers-only stream, a blocked broadcaster, or a dead stream.
 */
async function _assertLiveViewerAccess(streamId, viewerUid) {
  const snap = await db.collection('live_streams').doc(streamId).get();
  if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Live stream not found.');
  const stream = snap.data() || {};
  const hostId = stream.userId;
  if (!hostId) throw new functions.https.HttpsError('failed-precondition', 'Stream has no broadcaster.');
  if (stream.isDeleted === true || stream.status !== 'live') {
    throw new functions.https.HttpsError('failed-precondition', 'This live stream has ended.');
  }
  if (hostId !== viewerUid) {
    if (await _hasBlock(viewerUid, hostId)) {
      throw new functions.https.HttpsError('permission-denied', 'You cannot watch this live stream.');
    }
    const hostSnap = await db.collection('users').doc(hostId).get();
    const host = hostSnap.exists ? hostSnap.data() : {};
    const needsFollow = stream.visibility === 'followers' || host.isPrivate === true;
    if (stream.visibility === 'private' || (needsFollow && !(await _hasFollow(viewerUid, hostId)))) {
      throw new functions.https.HttpsError('permission-denied', 'You cannot watch this live stream.');
    }
  }
  return { stream, snap };
}

async function _hostLevel(hostId) {
  const snap = await db.collection('users').doc(hostId).get();
  const level = snap.exists ? Number(snap.data()?.level) : NaN;
  return Number.isFinite(level) && level > 0 ? level : 1;
}

exports.joinLiveStream = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const streamId = typeof data?.streamId === 'string' ? data.streamId.trim() : '';
  if (!streamId) throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
  await checkRateLimit(uid, 'joinLiveStream', 60, 60000);
  const { stream } = await _assertLiveViewerAccess(streamId, uid);
  const hostLevel = await _hostLevel(stream.userId);
  const viewerLimit = getLiveViewerLimit(hostLevel);
  const streamRef = db.collection('live_streams').doc(streamId);
  const viewerRef = db.collection('live_viewers').doc(`${streamId}_${uid}`);

  return db.runTransaction(async (tx) => {
    const [streamSnap, viewerSnap] = await Promise.all([tx.get(streamRef), tx.get(viewerRef)]);
    if (!streamSnap.exists) throw new functions.https.HttpsError('not-found', 'Live stream not found.');
    const current = streamSnap.data() || {};
    if (current.status !== 'live' || current.isDeleted === true) {
      throw new functions.https.HttpsError('failed-precondition', 'This live stream has ended.');
    }
    const existing = viewerSnap.exists ? viewerSnap.data() : null;
    if (existing && !existing.leftAt) {
      return { success: true, alreadyWatching: true, viewerCount: Number(current.viewerCount) || 0, viewerLimit };
    }
    const activeViewers = Number(current.viewerCount) || 0;
    if (activeViewers >= viewerLimit) {
      throw new functions.https.HttpsError('resource-exhausted', 'This live stream has reached its viewer limit.');
    }
    const now = admin.firestore.FieldValue.serverTimestamp();
    if (existing) {
      tx.update(viewerRef, { leftAt: null, joinedAt: now, updatedAt: now });
    } else {
      tx.set(viewerRef, {
        userId: uid,
        streamId,
        joinedAt: now,
        leftAt: null,
        watchDuration: 0,
        interactions: { comments: 0, gifts: 0, reactions: 0 },
        createdAt: now,
        updatedAt: now,
      });
    }
    tx.update(streamRef, {
      viewerCount: activeViewers + 1,
      updatedAt: now,
    });
    return { success: true, alreadyWatching: false, viewerCount: activeViewers + 1, viewerLimit };
  });
});

exports.leaveLiveStream = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const streamId = typeof data?.streamId === 'string' ? data.streamId.trim() : '';
  if (!streamId) throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
  await checkRateLimit(uid, 'leaveLiveStream', 60, 60000);
  const streamRef = db.collection('live_streams').doc(streamId);
  const viewerRef = db.collection('live_viewers').doc(`${streamId}_${uid}`);

  const result = await db.runTransaction(async (tx) => {
    const [viewerSnap, streamSnap] = await Promise.all([tx.get(viewerRef), tx.get(streamRef)]);
    if (!viewerSnap.exists) return { watchedMinutes: 0, alreadyLeft: true };
    const viewer = viewerSnap.data() || {};
    if (viewer.leftAt) return { watchedMinutes: Number(viewer.watchDuration) || 0, alreadyLeft: true };
    const joinedMs = viewer.joinedAt?.toMillis?.() || Date.now();
    const watchedMinutes = Math.max(0, Math.floor((Date.now() - joinedMs) / 60000));
    tx.update(viewerRef, {
      leftAt: admin.firestore.FieldValue.serverTimestamp(),
      watchDuration: (Number(viewer.watchDuration) || 0) + watchedMinutes,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    if (streamSnap.exists) {
      const stream = streamSnap.data() || {};
      tx.update(streamRef, {
        viewerCount: Math.max(0, (Number(stream.viewerCount) || 0) - 1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    return { watchedMinutes, alreadyLeft: false };
  });

  if (!result.alreadyLeft && result.watchedMinutes > 0) {
    await awardXpSafe(uid, 'live_minute', {
      count: Math.min(result.watchedMinutes, 240),
      source: `live:${streamId}:${uid}`,
    });
  }
  return { success: true, ...result };
});

exports.sendLiveComment = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const streamId = typeof data?.streamId === 'string' ? data.streamId.trim() : '';
  const content = cleanLiveText(data?.comment, 500);
  if (!streamId) throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
  if (!content) throw new functions.https.HttpsError('invalid-argument', 'Comment cannot be empty.');
  await checkRateLimit(uid, 'sendLiveComment', 60, 60000);
  await _assertLiveViewerAccess(streamId, uid);
  const userSnap = await db.collection('users').doc(uid).get();
  const user = userSnap.exists ? userSnap.data() : {};
  const displayName = user?.displayName || user?.username || null;
  const avatar = user?.photoURL || null;
  const ref = await db.collection('live_comments').add({
    streamId,
    userId: uid,
    username: user?.username || null,
    displayName,
    avatar,
    userAvatar: avatar,
    content,
    isPinned: false,
    isDeleted: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return {
    success: true,
    id: ref.id,
    streamId,
    userId: uid,
    displayName,
    avatar,
    content,
    createdAt: new Date().toISOString(),
  };
});

exports.startLiveStream = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  try {
    await checkRateLimit(uid, 'startLiveStream', 5, 60000);
  } catch (err) {
    if (err?.code === 'resource-exhausted') throw err;
    logger.warn('[live] start rate limit check failed', { error: err?.message });
  }

  const userRef = db.collection('users').doc(uid);
  const userSnap = await userRef.get();
  const user = userSnap.exists ? userSnap.data() : {};
  const level = Number(user?.level);
  if (!Number.isFinite(level) || level < Number(LEVEL_GATES.liveStreaming || 1)) {
    throw new functions.https.HttpsError('permission-denied', 'You are not eligible to start a live stream yet.');
  }

  const activeSnap = await db.collection('live_streams')
    .where('userId', '==', uid)
    .where('isDeleted', '==', false)
    .where('status', '==', 'live')
    .limit(1)
    .get();
  if (!activeSnap.empty) {
    throw new functions.https.HttpsError('failed-precondition', 'You already have an active live stream.');
  }

  const lastEnded = await db.collection('live_streams')
    .where('userId', '==', uid)
    .where('isDeleted', '==', false)
    .where('status', '==', 'ended')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get()
    .catch(() => null);
  const endedAt = lastEnded?.docs?.[0]?.data()?.endTime;
  if (endedAt?.toMillis && Date.now() - endedAt.toMillis() < LIVE_COOLDOWN_MS) {
    const remaining = Math.ceil((LIVE_COOLDOWN_MS - (Date.now() - endedAt.toMillis())) / 60000);
    throw new functions.https.HttpsError('failed-precondition', `Please wait ${remaining} more minute(s) before starting another stream.`);
  }

  const title = cleanLiveText(data?.title, 120);
  if (!title) throw new functions.https.HttpsError('invalid-argument', 'A live stream needs a title.');
  const description = cleanLiveText(data?.description, 500);
  const category = LIVE_CATEGORIES.has(data?.category) ? data.category : 'General';
  const visibility = ['public', 'followers', 'private'].includes(data?.visibility) ? data.visibility : 'public';
  const coinGoalRaw = Number(data?.coinGoal);
  const coinGoal = Number.isFinite(coinGoalRaw) && coinGoalRaw > 0 ? Math.min(100000, Math.round(coinGoalRaw)) : 0;

  const streamRef = db.collection('live_streams').doc();
  const stream = {
    id: streamRef.id,
    userId: uid,
    streamerName: user.displayName || user.username || null,
    streamerUsername: user.username || null,
    streamerAvatar: user.photoURL || null,
    streamerVerified: Boolean(user.isVerified || user.verified),
    title,
    description,
    category,
    pinnedComment: null,
    status: 'live',
    startTime: admin.firestore.FieldValue.serverTimestamp(),
    endTime: null,
    duration: 0,
    viewerCount: 0,
    maxViewers: 0,
    viewerLimit: getLiveViewerLimit(level),
    stats: {
      totalViewers: 0,
      totalTips: 0,
      totalGifts: 0,
      coinsEarned: 0,
    },
    monetization: {
      tipsEnabled: data?.tipsEnabled !== false,
      giftsEnabled: data?.giftsEnabled !== false,
      coinGoal,
      payPerView: false,
      price: 0,
    },
    visibility,
    isDeleted: false,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await streamRef.set(stream);
  return { success: true, stream: { ...stream, startTime: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } };
});

exports.endLiveStream = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const streamId = typeof data?.streamId === 'string' ? data.streamId.trim() : '';
  if (!streamId) throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
  try {
    await checkRateLimit(uid, 'endLiveStream', 20, 60000);
  } catch (err) {
    if (err?.code === 'resource-exhausted') throw err;
  }
  const ref = db.collection('live_streams').doc(streamId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Live stream not found.');
    const stream = snap.data();
    if (stream.userId !== uid) throw new functions.https.HttpsError('permission-denied', 'You can only end your own live stream.');
    if (stream.status !== 'live') throw new functions.https.HttpsError('failed-precondition', 'Stream is not currently live.');
    const startMs = stream.startTime?.toMillis?.() || Date.now();
    const duration = Math.max(0, Math.floor((Date.now() - startMs) / 60000));
    tx.update(ref, {
      status: 'ended',
      endTime: admin.firestore.FieldValue.serverTimestamp(),
      duration,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { stream, duration };
  });
  return {
    success: true,
    stream: {
      id: streamId,
      status: 'ended',
      duration: result.duration,
      totalViewers: result.stream.stats?.totalViewers || 0,
      coinsEarned: result.stream.stats?.coinsEarned || 0,
      viewerCount: result.stream.viewerCount || 0,
    },
  };
});

exports.onLiveViewerCreate = functions.firestore
  .document('live_viewers/{viewerId}')
  .onCreate(async (snap) => {
    const viewer = snap.data() || {};
    const streamId = viewer.streamId;
    if (!streamId) return;

    const streamRef = db.collection('live_streams').doc(streamId);
    await db.runTransaction(async (t) => {
      const streamSnap = await t.get(streamRef);
      if (!streamSnap.exists) return;
      const stream = streamSnap.data() || {};
      // A viewer row can be created after the stream ended (queued write,
      // stale tab). It must not move the distinct-viewer total for a finished
      // stream, and a deleted/hidden stream must not accrue reach.
      if (stream.status !== 'live' || stream.isDeleted === true) return;
      const stats = stream.stats || {};
      t.update(streamRef, {
        'stats.totalViewers': (stats.totalViewers || 0) + 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
  });


// ----------------------------------------------------------------------
//  Live-start fan-out and stale-stream sweep
// ----------------------------------------------------------------------
// A stream that flips to `live` is only useful if followers learn about it.
// The notification carries its own destination (`/live?stream=...`) and is
// suppressed by writeNotification for a blocked pair / a disabled preference.
exports.onLiveStreamStarted = functions.firestore
  .document('live_streams/{streamId}')
  .onWrite(async (change, context) => {
    const after = change.after.exists ? change.after.data() : null;
    const before = change.before.exists ? change.before.data() : null;
    if (!after || after.status !== 'live' || after.isDeleted === true) return;
    if (before && before.status === 'live') return;
    const streamerId = after.userId;
    if (!streamerId) return;

    const followersSnap = await db.collection('follows')
      .where('followingId', '==', streamerId)
      .limit(200)
      .get();
    const recipients = followersSnap.docs
      .map((d) => d.data().followerId)
      .filter((id) => id && id !== streamerId);
    if (recipients.length === 0) return;

    let streamerName = after.streamerName || after.displayName || null;
    let streamerAvatar = after.streamerAvatar || after.photoURL || null;
    if (!streamerName) {
      const streamerSnap = await db.collection('users').doc(streamerId).get().catch(() => null);
      const streamer = streamerSnap?.exists ? streamerSnap.data() : null;
      streamerName = streamer?.displayName || streamer?.username || null;
      streamerAvatar = streamer?.photoURL || null;
    }
    const title = after.title || 'Live now';
    const actionUrl = `/live?stream=${context.params.streamId}`;
    const noticeTitle = `${streamerName || 'Someone you follow'} is live`;
    for (let i = 0; i < recipients.length; i += 20) {
      const chunk = recipients.slice(i, i + 20);
      await Promise.allSettled(chunk.map(async (recipientId) => {
        await writeNotification(recipientId, {
          type: 'live_started',
          senderId: streamerId,
          title: noticeTitle,
          message: title,
          senderName: streamerName || undefined,
          senderAvatar: streamerAvatar || undefined,
          actionUrl,
          metadata: { streamId: context.params.streamId, actionUrl },
        });
        await enqueuePush(recipientId, {
          type: 'live_started',
          senderId: streamerId,
          title: noticeTitle,
          body: title,
          actionUrl,
          data: { streamId: context.params.streamId, actionUrl },
        });
      }));
    }
  });

// A stream whose broadcaster closed the tab without ending it stays `live`
// forever and keeps appearing in discovery. The client has no way to prove the
// broadcaster is gone, so a scheduled sweep closes streams older than 12h.
exports.expireStaleLiveStreams = functions.pubsub
  .schedule('every 10 minutes')
  .onRun(async () => {
    const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000);
    const snap = await db.collection('live_streams')
      .where('status', '==', 'live')
      .where('startTime', '<', cutoff)
      .limit(100)
      .get();
    if (snap.empty) return null;
    const batch = db.batch();
    const now = Date.now();
    snap.docs.forEach((doc) => {
      const startTime = doc.data().startTime?.toDate?.() || null;
      const duration = startTime ? Math.max(0, Math.floor((now - startTime.getTime()) / 60000)) : null;
      batch.update(doc.ref, {
        status: 'ended',
        // The explicit end path writes `endTime` and every reader/history
        // surface reads it. Writing only `endedAt` left swept streams with no
        // end timestamp.
        endTime: admin.firestore.FieldValue.serverTimestamp(),
        ...(duration !== null ? { duration } : {}),
        endedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        endedReason: 'stale_timeout',
      });
    });
    await batch.commit();
    return null;
  });
