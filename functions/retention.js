// functions/retention.js — retention sweep for operational collections
//
// Firestore TTL policies are a console setting (see the "REQUIRED FIRESTORE
// INDEXES" note in functions/notifications.js). Nothing in this repository
// creates them, so a project that was never configured keeps every operational
// row forever — including push payloads, which carry the notification body and
// the recipient's device token.
//
// This job is the in-code fallback: one bounded, single-field range query per
// collection (no composite index needed), a status filter applied in memory so
// a row that is still work-in-progress is never deleted, and a per-run cap so
// the sweep cannot read or write an unbounded amount.
//
// It deliberately does NOT touch evidence: moderation logs, report documents,
// earnings ledgers and audit trails are never listed here.

const functions = require('firebase-functions');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const logger = functions.logger;

const BATCH_LIMIT = 300;
const DELETE_CHUNK = 400;

/**
 * `keepStatuses` lists the states that must survive the sweep (a queued or
 * in-flight row is work, not garbage). A row whose status is not listed as
 * terminal is also kept — an unknown state is not evidence of completion.
 */
const RETENTION_POLICIES = [
  {
    collection: 'push_queue',
    field: 'createdAt',
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
    terminalStatuses: ['sent', 'failed'],
  },
  {
    collection: 'push_queue',
    field: 'createdAt',
    maxAgeMs: 30 * 24 * 60 * 60 * 1000,
    // A dead letter is investigated, then requeued or discarded by an admin;
    // 30 days keeps that window open.
    terminalStatuses: ['dead_letter'],
  },
  {
    collection: 'notification_dedupe',
    field: 'createdAt',
    maxAgeMs: 2 * 24 * 60 * 60 * 1000,
  },
  {
    collection: 'system_load_shards',
    field: 'updatedAt',
    maxAgeMs: 2 * 60 * 60 * 1000,
  },
];

/**
 * Build the sweep against a Firestore-like surface so the decision can be
 * exercised without an emulator (the production instance below is the only one
 * the scheduled job uses).
 */
function createRetentionSweep({ database, log = logger, now = () => Date.now() }) {
  async function sweepPolicy(policy) {
    const cutoff = new Date(now() - policy.maxAgeMs);
    const snap = await database.collection(policy.collection)
      .where(policy.field, '<', cutoff)
      .limit(BATCH_LIMIT)
      .get();

    const deletable = snap.docs.filter((doc) => {
      if (!policy.terminalStatuses) return true;
      return policy.terminalStatuses.includes(doc.data()?.status);
    });
    if (deletable.length === 0) {
      return { collection: policy.collection, deleted: 0, scanned: snap.size };
    }

    for (let i = 0; i < deletable.length; i += DELETE_CHUNK) {
      const batch = database.batch();
      deletable.slice(i, i + DELETE_CHUNK).forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
    return { collection: policy.collection, deleted: deletable.length, scanned: snap.size };
  }

  async function runRetentionSweep(policies = RETENTION_POLICIES) {
    const results = [];
    for (const policy of policies) {
      try {
        results.push(await sweepPolicy(policy));
      } catch (error) {
        // One bad collection must not stop the others; the failure is logged so
        // a missing index or a rules problem is visible instead of silent.
        log.error('retention sweep failed', {
          collection: policy.collection,
          error: error.message,
        });
        results.push({ collection: policy.collection, deleted: 0, error: error.message });
      }
    }
    return results;
  }

  return { sweepPolicy, runRetentionSweep };
}

const { runRetentionSweep } = createRetentionSweep({ database: db });

// Pub/Sub schedules evaluate in UTC by default; `.timeZone()` is not available
// on the builder in this firebase-functions version.
exports.purgeExpiredOperationalRows = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    const results = await runRetentionSweep();
    logger.info('retention sweep complete', { results });
    return null;
  });

// Plain exports for the guard suite; `merge()` only publishes functions that
// carry a trigger, so these are helpers.
exports.RETENTION_POLICIES = RETENTION_POLICIES;
exports.createRetentionSweep = createRetentionSweep;
exports.runRetentionSweep = runRetentionSweep;
