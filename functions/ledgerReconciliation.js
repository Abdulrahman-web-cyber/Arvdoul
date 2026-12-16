// functions/ledgerReconciliation.js — coin ledger vs wallet drift detector.
//
// The wallet balance (`users/{uid}.coins`) and the ledger
// (`coin_transactions`) are written by many paths: gifts, boosts, ads, event
// tickets, marketplace purchases, refunds, payouts. Every writer runs a
// transaction, so a drift means either a writer that skipped the ledger or a
// manual edit — the exact class of bug that makes a creator's balance a lie.
//
// This job does NOT repair anything: it detects and reports, because silently
// "fixing" a balance can hide the bug that produced it. It reads the recent
// ledger page (bounded, single-field range on `createdAt`), batches the wallet
// reads with `getAll`, and writes at most MAX_ALERTS drift rows per run to
// `platform_alerts` (admin-readable, server-written only).

const functions = require('firebase-functions');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

const { compareLedgerToWallets } = require('./ledgerMath');

const db = admin.firestore();
const logger = functions.logger;

const LOOKBACK_MS = 24 * 60 * 60 * 1000;
const LEDGER_LIMIT = 500;
const READ_CHUNK = 300;
const MAX_ALERTS = 50;

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

exports.reconcileCoinLedger = functions.pubsub
  .schedule('every 24 hours')
  .onRun(async () => {
    const since = admin.firestore.Timestamp.fromMillis(Date.now() - LOOKBACK_MS);
    const snap = await db.collection('coin_transactions')
      .where('createdAt', '>=', since)
      .orderBy('createdAt', 'desc')
      .limit(LEDGER_LIMIT)
      .get();

    const transactions = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    const wallets = new Map();
    for (const group of chunk(transactions, READ_CHUNK)) {
      const refs = group.map((tx) => db.collection('users').doc(tx.userId));
      // eslint-disable-next-line no-await-in-loop
      const docs = await db.getAll(...refs);
      docs.forEach((doc) => {
        if (doc.exists) wallets.set(doc.id, doc.data());
      });
    }

    const { checked, drifts } = compareLedgerToWallets(transactions, wallets);
    if (drifts.length === 0) {
      logger.info('Coin ledger reconciliation: no drift', { checked, scanned: transactions.length });
      return null;
    }

    const batch = db.batch();
    drifts.slice(0, MAX_ALERTS).forEach((drift) => {
      const ref = db.collection('platform_alerts').doc();
      batch.set(ref, {
        type: 'coin_balance_drift',
        severity: 'high',
        ...drift,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        resolved: false,
      });
    });
    await batch.commit();
    logger.error('Coin ledger reconciliation: drift detected', {
      checked,
      drifted: drifts.length,
      alerted: Math.min(drifts.length, MAX_ALERTS),
    });
    return null;
  });

