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

// Coin balances are reconciled, not trusted. This reports (never repairs) a
// user whose newest ledger `balanceAfter` disagrees with `users/{uid}.coins`:
// a silent correction would hide the writer bug that produced the drift.
exports.auditCoinBalanceDrift = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    const cutoff = new Date(Date.now() - LOOKBACK_MS);
    const snap = await db.collection('coin_transactions')
      .where('createdAt', '>=', cutoff)
      .orderBy('createdAt', 'desc')
      .limit(500)
      .get();
    const truncated = snap.size >= 500;

    const newestByUser = new Map();
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      const userId = String(data.userId || '');
      if (!userId || newestByUser.has(userId)) continue;
      const balanceAfter = Number(data.balanceAfter);
      if (!Number.isFinite(balanceAfter)) continue;
      newestByUser.set(userId, balanceAfter);
    }
    if (newestByUser.size === 0) return null;

    const ids = [...newestByUser.keys()];
    const privateSnaps = [];
    for (let i = 0; i < ids.length; i += 300) {
      const chunk = ids.slice(i, i + 300);
      const snaps = await db.getAll(...chunk.map((id) => db.collection('users_private').doc(id)));
      privateSnaps.push(...snaps);
    }
    // The authoritative balance lives on `users_private` (owner/admin only).
    // Reading the legacy public `users/{uid}.coins` compared the ledger against
    // a field the migration blanks, so every migrated account looked drifted.
    const drifted = [];
    for (const privateSnap of privateSnaps) {
      if (!privateSnap.exists) continue;
      const expected = newestByUser.get(privateSnap.id);
      const actual = asInt(privateSnap.data()?.coins);
      if (actual !== expected) {
        drifted.push({ userId: privateSnap.id, ledgerBalance: expected, profileBalance: actual });
      }
    }

    const findingRef = db.collection('reconciliation_findings').doc('coin_balance_drift');
    if (drifted.length > 0) {
      await findingRef.set({
        code: 'coin_balance_drift',
        severity: 'critical',
        message: `${drifted.length} coin balance(s) disagree with the ledger`,
        details: { sample: drifted.slice(0, 25), checked: newestByUser.size, truncated },
        status: 'open',
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      logger.error('coin balance drift detected', { drifted: drifted.length, sample: drifted.slice(0, 10) });
    } else if (!truncated) {
      // A clean sweep must retire the previous finding, or a fixed incident
      // stays "open" on the dashboard forever. A truncated sweep is not proof
      // that every active balance was checked, so it leaves the finding alone.
      await findingRef.set({
        code: 'coin_balance_drift',
        severity: 'info',
        message: 'No coin balance drift detected in the last 24 hours',
        details: { checked: newestByUser.size, truncated },
        status: 'resolved',
        resolvedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    return null;
  });

exports.auditLedgerDoubleEntryIntegrity = functions.pubsub
  .schedule('every 12 hours')
  .onRun(async () => {
    const cutoff = new Date(Date.now() - LOOKBACK_MS);
    const pairBalances = new Map();
    let entriesScanned = 0;
    let cursor = null;
    let truncated = false;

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
      if (page === 3 && snap.size === AUDIT_PAGE_SIZE) truncated = true;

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

    const findingRef = db.collection('reconciliation_findings').doc('double_entry_audit');
    if (imbalanced.length > 0) {
      logger.error('Double-entry ledger imbalance detected', {
        entriesScanned,
        imbalancedCount: imbalanced.length,
        sample: imbalanced.slice(0, 10),
        truncated,
      });
      await db.collection('financial_reconciliations').add({
        kind: 'double_entry_audit',
        status: 'anomaly',
        entriesScanned,
        truncated,
        imbalancedCount: imbalanced.length,
        sample: imbalanced.slice(0, 20),
        createdAt: FieldValue.serverTimestamp(),
      });
      await findingRef.set({
        code: 'double_entry_audit',
        severity: 'critical',
        message: `${imbalanced.length} ledger transaction group(s) do not balance`,
        details: { entriesScanned, truncated, sample: imbalanced.slice(0, 20) },
        status: 'open',
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } else {
      logger.info('Double-entry ledger audit clean', {
        entriesScanned,
        groupsChecked: pairBalances.size,
        truncated,
      });
      if (!truncated) {
        await findingRef.set({
          code: 'double_entry_audit',
          severity: 'info',
          message: 'No double-entry ledger imbalance detected',
          details: { entriesScanned, groupsChecked: pairBalances.size },
          status: 'resolved',
          resolvedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
    }
    return null;
  });
