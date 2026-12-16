'use strict';
/**
 * Live/Spaces signaling transport lifecycle.
 *
 * The Firestore transport (see `src/services/realtimeRoomClient.js`) writes one
 * document per presence beat, per SDP/ICE signal and per broadcast event. The
 * clients delete what they consume, but a crashed tab, a peer that left before
 * reading its signal, or an ended stream leaves rows behind forever. On a busy
 * platform that is unbounded growth in a subcollection nobody reads again.
 *
 * This sweep is bounded (200 docs per collection per run) and runs every five
 * minutes. Signals are only useful for seconds; broadcast events for the life
 * of a stream; presence rows for a few missed heartbeats. Anything older than
 * those windows is dead weight.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { log } = require('./logger');

const db = admin.firestore();

const SIGNAL_TTL_MS = 2 * 60 * 1000;
const EVENT_TTL_MS = 60 * 60 * 1000;
const PRESENCE_TTL_MS = 10 * 60 * 1000;
const SWEEP_BATCH = 200;

async function sweepCollectionGroup(name, field, cutoffMs) {
  let deleted = 0;
  for (;;) {
    const snapshot = await db
      .collectionGroup(name)
      .where(field, '<', new Date(cutoffMs))
      .orderBy(field)
      .limit(SWEEP_BATCH)
      .get();
    if (snapshot.empty) break;
    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snapshot.size;
    if (snapshot.size < SWEEP_BATCH) break;
  }
  return deleted;
}

exports.sweepLiveRoomTransport = functions.pubsub.schedule('every 5 minutes').onRun(async () => {
  const now = Date.now();
  const results = { signals: 0, events: 0, presence: 0, legacyPresence: 0, failed: [] };

  for (const [key, name, field, ttl] of [
    ['signals', 'signals', 'createdAt', SIGNAL_TTL_MS],
    ['events', 'room_events', 'createdAt', EVENT_TTL_MS],
    ['presence', 'participants', 'updatedAt', PRESENCE_TTL_MS],
    // Presence rows written before `updatedAt` existed only carry the client
    // clock; sweep them too, or those rows are never collected (Firestore
    // omits documents that lack the filtered field).
    ['legacyPresence', 'participants', 'lastSeenMs', PRESENCE_TTL_MS],
  ]) {
    try {
      results[key] = await sweepCollectionGroup(name, field, now - ttl);
    } catch (error) {
      // One collection failing must not stop the other two; a missing index or
      // a transient error is reported, not swallowed.
      results.failed.push({ collection: name, error: error.message });
      log('WARN', 'live room transport sweep failed', { collection: name, error: error.message });
    }
  }

  log('INFO', 'live room transport sweep complete', results);
  return results;
});
