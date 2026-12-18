// functions/ledgerReconciliation.js
//
// Scheduled double-entry invariant auditor for `ledger_entries`.
// Verifies that debits and credits linked by `linkedEntryId` / `transactionId`
// balance to zero, recording an alert finding if drift is detected.
// Distinct from `functions/financialEngine.js#dailyFinancialReconciliation`.

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { logger } = require('./logger');
const { asInt } = require('./financialMath.cjs');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
const { FieldValue } = admin.firestore;

const AUDIT_PAGE_SIZE = 300;
const LOOKBACK_MS = 24 * 60 * 60 * 1000;

exports.auditLedgerDoubleEntryIntegrity = functions.pubsub
  .schedule('every 12 hours')
  .onRun(async () => {
    const cutoff = new Date(Date.now() - LOOKBACK_MS);
    const pairBalances = new Map();
    let entriesScanned = 0;
    let cursor = null;

    for (let page = 0; page < 4; page += 1) {
      let query = db
        .collection('ledger_entries')
        .where('createdAt', '>=', cutoff)
        .orderBy('createdAt', 'desc')
        .limit(AUDIT_PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);

      const snap = await query.get();
      if (snap.empty) break;

      cursor = snap.docs[snap.docs.length - 1];
      entriesScanned += snap.size;

      for (const doc of snap.docs) {
        const d = doc.data() || {};
        const groupId = String(d.linkedEntryId || d.transactionId || doc.id);
        const amount = asInt(d.amount);
        const signed = String(d.type || '').toLowerCase() === 'credit' ? amount : -amount;
        const entry = pairBalances.get(groupId) || { net: 0, count: 0 };
        entry.net += signed;
        entry.count += 1;
        pairBalances.set(groupId, entry);
      }

      if (snap.size < AUDIT_PAGE_SIZE) break;
    }

    const imbalanced = [];
    for (const [groupId, stats] of pairBalances.entries()) {
      if (stats.net !== 0) {
        imbalanced.push({ groupId, net: stats.net, legs: stats.count });
      }
    }

    if (imbalanced.length > 0) {
      logger.error('Double-entry ledger imbalance detected', {
        entriesScanned,
        imbalancedCount: imbalanced.length,
        sample: imbalanced.slice(0, 10),
      });
      await db.collection('financial_reconciliations').add({
        kind: 'double_entry_audit',
        status: 'anomaly',
        entriesScanned,
        imbalancedCount: imbalanced.length,
        sample: imbalanced.slice(0, 20),
        createdAt: FieldValue.serverTimestamp(),
      });
    } else {
      logger.info('Double-entry ledger audit clean', {
        entriesScanned,
        groupsChecked: pairBalances.size,
      });
    }
    return null;
  });
