// functions/liveRooms.js
//
// Scheduled janitor for ephemeral WebRTC signaling & presence transport stored
// under `live_rooms/{streamId}` and `space_rooms/{spaceId}` (`participants`,
// `signals`, `room_events`). Leaves parent `live_streams` and `spaces`
// documents untouched.

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { logger } = require('./logger');
const { mapWithConcurrency } = require('./concurrency');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const ROOM_PAGE_LIMIT = 40;
const SUBCOL_BATCH_LIMIT = 200;
const SIGNAL_TTL_MS = 2 * 60 * 1000;
const PARTICIPANT_TTL_MS = 10 * 60 * 1000;
const EVENT_TTL_MS = 60 * 60 * 1000;
const EMPTY_ROOM_TTL_MS = 60 * 60 * 1000;

async function sweepSubcollectionExpired(roomRef, subcollection, field, cutoffDate) {
  let deleted = 0;
  for (let page = 0; page < 5; page += 1) {
    const snap = await roomRef
      .collection(subcollection)
      .where(field, '<', cutoffDate)
      .limit(SUBCOL_BATCH_LIMIT)
      .get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < SUBCOL_BATCH_LIMIT) break;
  }
  return deleted;
}

exports.sweepLiveRoomTransport = functions.pubsub
  .schedule('every 5 minutes')
  .onRun(async () => {
    const nowMs = Date.now();
    const signalCutoff = new Date(nowMs - SIGNAL_TTL_MS);
    const participantCutoff = new Date(nowMs - PARTICIPANT_TTL_MS);
    const eventCutoff = new Date(nowMs - EVENT_TTL_MS);
    const emptyRoomCutoff = nowMs - EMPTY_ROOM_TTL_MS;

    let roomsScanned = 0;
    let rowsDeleted = 0;

    for (const collectionName of ['live_rooms', 'space_rooms']) {
      let cursor = null;
      for (let page = 0; page < 5; page += 1) {
        let query = db.collection(collectionName).orderBy('__name__').limit(ROOM_PAGE_LIMIT);
        if (cursor) query = query.startAfter(cursor);
        const roomSnap = await query.get();
        if (roomSnap.empty) break;

        roomsScanned += roomSnap.size;
        cursor = roomSnap.docs[roomSnap.docs.length - 1];

        const counts = await mapWithConcurrency(roomSnap.docs, 6, async (roomDoc) => {
          try {
            const [sigDel, partDel, evtDel] = await Promise.all([
              sweepSubcollectionExpired(roomDoc.ref, 'signals', 'createdAt', signalCutoff),
              sweepSubcollectionExpired(roomDoc.ref, 'participants', 'updatedAt', participantCutoff),
              sweepSubcollectionExpired(roomDoc.ref, 'room_events', 'createdAt', eventCutoff),
            ]);
            const roomData = roomDoc.data() || {};
            const updatedAtDate = roomData.updatedAt?.toDate?.() || roomData.createdAt?.toDate?.() || null;
            if (updatedAtDate && updatedAtDate.getTime() < emptyRoomCutoff) {
              const remaining = await roomDoc.ref.collection('participants').limit(1).get();
              if (remaining.empty) {
                await roomDoc.ref.delete().catch(() => null);
              }
            }
            return sigDel + partDel + evtDel;
          } catch (err) {
            logger.warn('liveRooms sweep skipped room', { collection: collectionName, roomId: roomDoc.id, error: err?.message });
            return 0;
          }
        });

        rowsDeleted += counts.reduce((acc, n) => acc + n, 0);
        if (roomSnap.size < ROOM_PAGE_LIMIT) break;
      }
    }

    if (rowsDeleted > 0) {
      logger.info('Swept stale live room transport entries', { roomsScanned, rowsDeleted });
    }
    return null;
  });
