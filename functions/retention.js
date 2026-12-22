// functions/retention.js
//
// Bounded daily retention sweeper for ephemeral operational collections
// (`push_queue`, `notification_dedupe`, `system_load_shards`, `answer_idempotency`).
// Moderation evidence, user reports, legal holds, and financial ledger entries
// are strictly excluded from automatic purging.

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { logger } = require('./logger');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const RETENTION_BATCH = 300;
const MAX_PAGES_PER_COLLECTION = 10;
const PUSH_SENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PUSH_DEAD_TTL_MS = 30 * 24 * 60 * 60 * 1000;

async function drainExpiredByField(collectionName, field, cutoffDate, filterFn = null) {
  let deleted = 0;
  let cursor = null;

  for (let page = 0; page < MAX_PAGES_PER_COLLECTION; page += 1) {
    let query = db
      .collection(collectionName)
      .where(field, '<', cutoffDate)
      .orderBy(field, 'asc')
      .limit(RETENTION_BATCH);
    if (cursor) query = query.startAfter(cursor);

    const snap = await query.get();
    if (snap.empty) break;

    cursor = snap.docs[snap.docs.length - 1];
    const toDelete = filterFn ? snap.docs.filter((doc) => filterFn(doc.data() || {})) : snap.docs;

    if (toDelete.length > 0) {
      const batch = db.batch();
      toDelete.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
      deleted += toDelete.length;
    }

    if (snap.size < RETENTION_BATCH) break;
  }

  return deleted;
}

exports.purgeExpiredOperationalRows = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    const nowMs = Date.now();
    const nowTimestamp = admin.firestore.Timestamp.fromMillis(nowMs);
    const sentCutoffMs = nowMs - PUSH_SENT_TTL_MS;
    const deadCutoffMs = nowMs - PUSH_DEAD_TTL_MS;

    const results = {};

    results.push_queue = await drainExpiredByField(
      'push_queue',
      'expireAt',
      nowTimestamp,
      (data) => {
        const status = String(data.status || '').toLowerCase();
        // Never purge active pending/processing work
        if (status === 'pending' || status === 'processing') return false;
        const updatedMs = data.updatedAt?.toMillis?.() || data.createdAt?.toMillis?.() || 0;
        if (status === 'dead_letter') {
          return updatedMs === 0 || updatedMs < deadCutoffMs;
        }
        return updatedMs === 0 || updatedMs < sentCutoffMs;
      }
    ).catch((err) => {
      logger.warn('retention sweep failed for push_queue', { error: err?.message });
      return 0;
    });

    results.notification_dedupe = await drainExpiredByField(
      'notification_dedupe',
      'expireAt',
      nowTimestamp
    ).catch((err) => {
      logger.warn('retention sweep failed for notification_dedupe', { error: err?.message });
      return 0;
    });

    results.system_load_shards = await drainExpiredByField(
      'system_load_shards',
      'expireAt',
      nowTimestamp
    ).catch((err) => {
      logger.warn('retention sweep failed for system_load_shards', { error: err?.message });
      return 0;
    });

    // A Q&A idempotency key is a 7-day dedupe cache, not evidence: replaying an
    // answer after the window is acceptable, and the row has no other reader.
    results.answer_idempotency = await drainExpiredByField(
      'answer_idempotency',
      'expireAt',
      nowTimestamp
    ).catch((err) => {
      logger.warn('retention sweep failed for answer_idempotency', { error: err?.message });
      return 0;
    });

    const total = Object.values(results).reduce((sum, n) => sum + Number(n || 0), 0);
    if (total > 0) {
      logger.info('Purged expired operational rows', { total, results });
    }
    return null;
  });
