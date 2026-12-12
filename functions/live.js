// functions/live.js — live-stream aggregate triggers.
//
// The parent `live_streams/{streamId}` document is owner-write-only (a viewer
// cannot touch it), while the viewer's own `live_viewers/{streamId}_{viewerId}`
// record IS client-writable. A viewer's client therefore cannot maintain the
// stream's running totals, so they are derived server-side here.
//
// `stats.totalViewers` is the count of distinct viewers who ever joined the
// stream: it is incremented once when a viewer record is created (a re-join
// updates the existing record, so it is never double-counted) and never
// decremented on leave. The live "who is watching now" number is the sharded
// `live_streams/{id}` `viewerCount` counter, which the client maintains and
// `liveService.getLiveStream` overlays on read.
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { writeNotification } = require('./notificationWriter');
const { enqueuePush } = require('./pushQueue');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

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
      const stats = streamSnap.data().stats || {};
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
