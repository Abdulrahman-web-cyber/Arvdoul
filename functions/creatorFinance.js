// functions/creatorFinance.js — the single purchased-coin spend and creator
// cash-earnings engine.
//
// The old economy credited a gift recipient with coins and later converted the
// recipient's coin balance to cash. That created an unbacked cash liability:
// promotional coins, level rewards and rewarded-ad coins all became
// withdrawable. This module keeps the two ledgers separate:
//
//   * coins are account-bound purchased spending credits (no cash value)
//   * creator earnings are cash-denominated payables funded only by a verified
//     purchase allocation that is consumed by the spend
//
// Every gift/tip/paid-content path must call `settlePurchasedGift` (or the
// split helpers) inside its Firestore transaction. No client may write any of
// these collections.

const crypto = require('crypto');
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const {
  CREATOR_SHARE_RATE_VERSION,
  COIN_ALLOCATION_METHOD,
  getCreatorCapabilities,
  resolveCommissionPolicy,
  computeRiskAdjustedHoldDays,
} = require('./levelConfig.cjs');
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');
const { logger } = require('./logger');
const { assertGiftPolicyAllowed } = require('./giftPolicy');
const { isFlagEnabled } = require('./featureFlags');
const { callableOptions } = require('./callableOptions');
const { writeNotification } = require('./notificationWriter');

const db = admin.firestore();

const ALLOCATION_PAGE_SIZE = 100;
const SUPPORTED_CURRENCY = 'USD';

function asMinor(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function allocationValue(doc) {
  const data = doc.data();
  const remainingCoins = Number(data.remainingCoins) || 0;
  const originalCoins = Number(data.originalCoins) || 0;
  const eligible = asMinor(data.eligibleNetValueMinor);
  const storedRemaining = data.remainingValueMinor;
  if (storedRemaining != null) {
    const stored = Number(storedRemaining);
    return Number.isFinite(stored) ? Math.max(0, Math.round(stored)) : 0;
  }
  if (remainingCoins <= 0 || originalCoins <= 0) return 0;
  return Math.floor((eligible * remainingCoins) / originalCoins);
}

async function readSpendableAllocations(t, uid, neededCoins = 0) {
  const docs = [];
  let lastDoc = null;
  let totalCoins = 0;
  // One page is not enough for a large spend funded by many small purchases.
  // Read pages until the requested units are covered (bounded), all before the
  // transaction's first write.
  for (let page = 0; page < 10; page += 1) {
    let query = db.collection('coin_allocations')
      .where('uid', '==', uid)
      .where('remainingCoins', '>', 0)
      .orderBy('createdAt', 'asc')
      .limit(ALLOCATION_PAGE_SIZE);
    if (lastDoc) query = query.startAfter(lastDoc);
    const snap = await t.get(query);
    for (const doc of snap.docs) {
      // A gateway purchase is mirrored to Firestore for display, but its spend
      // authority is the Supabase allocation. Counting it here too lets the
      // same lot fund a legacy gift after the gateway already spent it.
      if (doc.data().gatewayManaged === true) continue;
      docs.push(doc);
      totalCoins += Number(doc.data().remainingCoins) || 0;
    }
    if (snap.size < ALLOCATION_PAGE_SIZE || totalCoins >= neededCoins) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  return docs;
}

/**
 * Consume purchased coin allocations FIFO and write the coin-side ledger.
 * Throws when the sender has no eligible purchased allocation for the full
 * amount — a legacy promotional balance is intentionally unspendable.
 *
 * @returns {Promise<{valueMinor:number,currency:string,allocations:Array,newBalance:number}>}
 */
async function spendPurchasedCoins(t, {
  uid,
  coinUnits,
  sourceType,
  sourceId,
  metadata = {},
  idempotencyKey = null,
}) {
  const units = Math.max(0, Math.floor(Number(coinUnits) || 0));
  if (!uid || units <= 0) {
    throw new functions.https.HttpsError('invalid-argument', 'A positive coin spend is required.');
  }

  const balance = await readCoinBalance(t, uid, { fallbackToPublic: true });
  if (balance.available < units) {
    throw new functions.https.HttpsError('failed-precondition', 'Insufficient available purchased coins.');
  }

  const docs = await readSpendableAllocations(t, uid, units);
  let remaining = units;
  let valueMinor = 0;
  const allocations = [];

  for (const doc of docs) {
    if (remaining <= 0) break;
    const data = doc.data();
    const currency = String(data.currency || SUPPORTED_CURRENCY).toUpperCase();
    if (currency !== SUPPORTED_CURRENCY) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Unsupported coin allocation currency: ${currency}.`
      );
    }
    const availableCoins = Number(data.remainingCoins) || 0;
    if (availableCoins <= 0) continue;
    const take = Math.min(availableCoins, remaining);
    const remainingValue = allocationValue(doc);
    const takeValue = take === availableCoins
      ? remainingValue
      : Math.floor((remainingValue * take) / availableCoins);

    t.update(doc.ref, {
      remainingCoins: availableCoins - take,
      remainingValueMinor: Math.max(0, remainingValue - takeValue),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      version: admin.firestore.FieldValue.increment(1),
    });

    allocations.push({
      allocationId: doc.id,
      purchaseId: data.purchaseId || null,
      coins: take,
      valueMinor: takeValue,
      currency,
    });
    valueMinor += takeValue;
    remaining -= take;
  }

  if (remaining > 0) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'No purchased coin allocation backs this spend. Free or promotional coins cannot be used for gifts.'
    );
  }

  const newBalance = balance.coins - units;
  writeCoinBalance(t, uid, { coins: newBalance });

  const now = admin.firestore.FieldValue.serverTimestamp();
  const txRef = db.collection('coin_transactions').doc();
  t.set(txRef, {
    userId: uid,
    type: 'debit',
    amount: units,
    reason: sourceType,
    metadata: { ...metadata, sourceId },
    idempotencyKey,
    balanceAfter: newBalance,
    createdAt: now,
    expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  });

  for (const allocation of allocations) {
    t.set(db.collection('coin_ledger').doc(), {
      uid,
      transactionId: txRef.id,
      allocationId: allocation.allocationId,
      coinUnits: allocation.coins,
      valueMinor: allocation.valueMinor,
      currency: allocation.currency,
      entryType: sourceType,
      direction: 'debit',
      sourceType,
      sourceId,
      idempotencyKey,
      createdAt: now,
      schemaVersion: 1,
    });
  }

  // A spend destroys the coin units (the value moves to creator earnings), so
  // the incremental supply counter must fall with the balance or the daily
  // audit reports permanent drift.
  t.set(db.collection('system').doc('coin_supply'), {
    totalCoins: admin.firestore.FieldValue.increment(-units),
  }, { merge: true });

  return { valueMinor, currency: SUPPORTED_CURRENCY, allocations, newBalance, transactionId: txRef.id };
}

/**
 * Credit a creator's cash-denominated pending earnings and the platform's
 * share. The eligible value comes from the purchase allocation consumed above,
 * never from a coin-count conversion.
 */
function creditCreatorEarnings(t, {
  creatorUid,
  valueMinor,
  currency = SUPPORTED_CURRENCY,
  sourceType,
  sourceId,
  metadata = {},
  rate = null,
  hasPayoutHold = false,
  hasRecentDispute = false,
  policyOverride = null,
}) {
  const policy = resolveCommissionPolicy(sourceType, policyOverride);
  const resolvedRate = rate != null && Number.isFinite(Number(rate))
    ? Math.max(0, Math.min(Number(rate), 0.85))
    : policy.creatorRate;
  const eligible = asMinor(valueMinor);
  const creatorShare = Math.floor(eligible * resolvedRate);
  const platformShare = Math.max(0, eligible - creatorShare);
  if (!creatorUid || eligible <= 0) {
    return {
      creatorShareMinor: 0,
      platformShareMinor: 0,
      eligibleValueMinor: eligible,
      creatorShareRate: resolvedRate,
      rateVersion: CREATOR_SHARE_RATE_VERSION,
      policyVersion: policy.policyVersion,
      calculationBase: policy.calculationBase,
      holdDays: policy.defaultHoldDays,
      reserveReason: 'zero_value',
      currency,
    };
  }

  const { holdDays, reserveReason } = computeRiskAdjustedHoldDays({
    defaultHoldDays: policy.defaultHoldDays,
    hasPayoutHold,
    hasRecentDispute,
    amountMinor: eligible,
  });
  const now = admin.firestore.FieldValue.serverTimestamp();
  const availableAt = new Date(Date.now() + holdDays * 24 * 60 * 60 * 1000);
  const commissionPolicySnapshot = {
    category: policy.category,
    creatorRate: resolvedRate,
    platformRate: Number((1 - resolvedRate).toFixed(4)),
    calculationBase: policy.calculationBase,
    processingCostResponsibility: policy.processingCostResponsibility,
    refundResponsibility: policy.refundResponsibility,
    policyVersion: policy.policyVersion,
    holdDays,
    reserveReason,
  };

  t.set(db.collection('creator_earnings_ledger').doc(), {
    ...metadata,
    creatorId: creatorUid,
    creatorUid,
    sourceType,
    sourceId,
    grossValueMinor: eligible,
    eligibleNetValueMinor: eligible,
    adjustmentMinor: 0,
    creatorShareRate: resolvedRate,
    platformShareRate: Number((1 - resolvedRate).toFixed(4)),
    rateVersion: CREATOR_SHARE_RATE_VERSION,
    policyVersion: policy.policyVersion,
    calculationBase: policy.calculationBase,
    holdDays,
    reserveReason,
    commissionPolicySnapshot,
    amountMinor: creatorShare,
    amountCents: creatorShare, // legacy reader compatibility
    platformAmountMinor: platformShare,
    currency,
    status: 'pending',
    availableAt,
    createdAt: now,
    updatedAt: now,
  });

  t.set(db.collection('creator_balances').doc(creatorUid), {
    currency,
    pendingMinor: admin.firestore.FieldValue.increment(creatorShare),
    lifetimeEarnedMinor: admin.firestore.FieldValue.increment(creatorShare),
    updatedAt: now,
    projectionVersion: admin.firestore.FieldValue.increment(1),
  }, { merge: true });

  if (platformShare > 0 || creatorShare > 0) {
    t.set(db.collection('platform_revenue').doc(`creator_share_${sourceType}_${sourceId}`), {
      type: 'creator_share',
      accountingCategory: 'creator_revenue',
      creatorId: creatorUid,
      sourceType,
      sourceId,
      grossValueMinor: eligible,
      creatorAmountMinor: creatorShare,
      platformAmountMinor: platformShare,
      currency,
      rateVersion: CREATOR_SHARE_RATE_VERSION,
      policyVersion: policy.policyVersion,
      calculationBase: policy.calculationBase,
      createdAt: now,
    }, { merge: true });
  }

  const journalRef = db.collection('financial_journals').doc();
  t.set(journalRef, {
    transactionId: sourceId,
    eventType: `${sourceType}_creator_share`,
    currency,
    status: 'posted',
    grossValueMinor: eligible,
    createdAt: now,
    schemaVersion: 1,
  });
  const entries = [
    { account: 'creator_revenue_expense', direction: 'debit', amountMinor: eligible },
    { account: `creator:${creatorUid}:pending`, direction: 'credit', amountMinor: creatorShare },
  ];
  if (platformShare > 0) {
    entries.push({ account: 'platform:gift_revenue', direction: 'credit', amountMinor: platformShare });
  }
  for (const entry of entries) {
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: sourceId,
      eventType: `${sourceType}_creator_share`,
      currency,
      ...entry,
      createdAt: now,
      schemaVersion: 1,
    });
  }

  return {
    creatorShareMinor: creatorShare,
    platformShareMinor: platformShare,
    eligibleValueMinor: eligible,
    creatorShareRate: resolvedRate,
    rateVersion: CREATOR_SHARE_RATE_VERSION,
    policyVersion: policy.policyVersion,
    calculationBase: policy.calculationBase,
    holdDays,
    reserveReason,
    currency,
  };
}

/**
 * One call for every purchased-coin gift/tip/paid-content path.
 */
async function settlePurchasedGift(t, {
  senderUid,
  recipientUid,
  coinUnits,
  sourceType,
  sourceId,
  metadata = {},
  idempotencyKey = null,
}) {
  if (!recipientUid) throw new functions.https.HttpsError('internal', 'Gift recipient missing.');
  if (senderUid === recipientUid) {
    throw new functions.https.HttpsError('invalid-argument', 'You cannot send a gift to yourself.');
  }
  const spend = await spendPurchasedCoins(t, {
    uid: senderUid,
    coinUnits,
    sourceType,
    sourceId,
    metadata,
    idempotencyKey,
  });
  const earning = creditCreatorEarnings(t, {
    creatorUid: recipientUid,
    valueMinor: spend.valueMinor,
    currency: spend.currency,
    sourceType,
    sourceId,
    metadata,
  });
  return { ...spend, ...earning };
}

async function reverseCreatorPayoutTransfer({
  transferId,
  amountReversedMinor = null,
  reversalId = null,
  reason = 'transfer_reversed',
}) {
  if (!transferId) return { found: false, reversed: false };
  const payoutQuery = await db.collection('creator_payouts')
    .where('providerTransferId', '==', transferId)
    .limit(1)
    .get();
  if (payoutQuery.empty) {
    return { found: false, reversed: false };
  }

  const payoutRef = payoutQuery.docs[0].ref;
  const outcome = await db.runTransaction(async (t) => {
    const snap = await t.get(payoutRef);
    if (!snap.exists) return { found: false, reversed: false };
    const payout = snap.data();
    if (payout.status === 'reversed') {
      return { found: true, reversed: false, duplicate: true, payoutId: snap.id };
    }
    if (payout.status !== 'paid') {
      return { found: true, reversed: false, skippedStatus: payout.status, payoutId: snap.id };
    }

    const totalPaidMinor = Math.max(0, Math.round(Number(payout.amountMinor) || 0));
    const reversedMinor = amountReversedMinor != null
      ? Math.min(totalPaidMinor, Math.max(0, Math.round(Number(amountReversedMinor) || 0)))
      : totalPaidMinor;
    if (reversedMinor <= 0) {
      return { found: true, reversed: false, payoutId: snap.id };
    }

    const creatorUid = payout.creatorId;
    const currency = payout.currency || 'USD';
    const balanceRef = db.collection('creator_balances').doc(creatorUid);
    const balanceSnap = await t.get(balanceRef);
    const balanceData = balanceSnap.exists ? balanceSnap.data() : {};
    const currentPaid = Math.max(0, Math.round(Number(balanceData.paidMinor) || 0));
    const paidDecrement = Math.min(currentPaid, reversedMinor);

    t.update(payoutRef, {
      status: 'reversed',
      reversedAmountMinor: reversedMinor,
      reversalId: reversalId || null,
      reversalReason: String(reason || 'transfer_reversed').slice(0, 500),
      reversedAt: serverTS(),
      updatedAt: serverTS(),
    });

    t.set(balanceRef, {
      currency,
      ...(paidDecrement > 0 ? { paidMinor: admin.firestore.FieldValue.increment(-paidDecrement) } : {}),
      heldMinor: admin.firestore.FieldValue.increment(reversedMinor),
      updatedAt: serverTS(),
      projectionVersion: admin.firestore.FieldValue.increment(1),
    }, { merge: true });

    t.set(db.collection('users_private').doc(creatorUid), {
      payoutHold: true,
      payoutHoldSources: admin.firestore.FieldValue.arrayUnion(`transfer_reversal_${transferId}`),
      disputeHoldReason: `Stripe Connect transfer ${transferId} reversed (${reason}). Held pending admin review.`,
      updatedAt: serverTS(),
    }, { merge: true });

    const journalRef = db.collection('financial_journals').doc();
    t.set(journalRef, {
      transactionId: snap.id,
      eventType: 'creator_payout_transfer_reversed',
      currency,
      status: 'posted',
      amountMinor: reversedMinor,
      providerTransferId: transferId,
      reversalId: reversalId || null,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: snap.id,
      eventType: 'creator_payout_transfer_reversed',
      account: `creator:${creatorUid}:paid`,
      direction: 'debit',
      amountMinor: reversedMinor,
      currency,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: snap.id,
      eventType: 'creator_payout_transfer_reversed',
      account: `creator:${creatorUid}:held`,
      direction: 'credit',
      amountMinor: reversedMinor,
      currency,
      createdAt: serverTS(),
      schemaVersion: 1,
    });

    t.set(db.collection('admin_notifications').doc(`transfer_rev_${transferId}`), {
      type: 'creator_payout_transfer_reversed',
      payoutId: snap.id,
      creatorId: creatorUid,
      transferId,
      amountReversedMinor: reversedMinor,
      currency,
      reason: String(reason || 'transfer_reversed').slice(0, 300),
      createdAt: serverTS(),
    }, { merge: true });

    return { found: true, reversed: true, payoutId: snap.id, creatorId: creatorUid, reversedMinor };
  });

  return outcome;
}

module.exports = {
  SUPPORTED_CURRENCY,
  spendPurchasedCoins,
  creditCreatorEarnings,
  settlePurchasedGift,
  reverseCreatorPayoutTransfer,
  allocationValue,
  COIN_ALLOCATION_METHOD,
};

// ---------------------------------------------------------------------------
// Creator cash payouts
// ---------------------------------------------------------------------------

const Stripe = require('stripe');
const { getUserIdFromContext, getRuntimeConfig, assertAdminRole } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const {
  CREATOR_PAYOUT_CURRENCIES,
  MIN_CREATOR_PAYOUT_MINOR,
  MAX_CREATOR_PAYOUT_MINOR,
} = require('./levelConfig.cjs');
const {
  validatePayoutJurisdiction,
  CREATOR_TAX_CLASSIFICATIONS,
  TAX_DECLARATION_STATUSES,
  normalizeCountryCode,
} = require('./jurisdictionCatalog.cjs');

let stripeClient = null;
function getStripe() {
  if (stripeClient) return stripeClient;
  const key = getRuntimeConfig('STRIPE_SECRET_KEY', 'stripe.secret_key');
  if (!key) return null;
  stripeClient = Stripe(key);
  return stripeClient;
}

const serverTS = () => admin.firestore.FieldValue.serverTimestamp();

async function releaseEarning(entryId) {
  const ref = db.collection('creator_earnings_ledger').doc(entryId);
  return db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) return false;
    const data = snap.data();
    if (data.status !== 'pending') return false;
    const availableAt = data.availableAt?.toMillis?.() ?? 0;
    if (availableAt > Date.now()) return false;
    const amountMinor = Math.max(0, Math.round(Number(data.amountMinor) || 0));
    if (amountMinor <= 0) {
      // A zero-share row (a sub-cent gift) must leave the pending queue or it
      // occupies the scheduled release page forever.
      t.update(ref, {
        status: 'available',
        releasedAt: serverTS(),
        updatedAt: serverTS(),
        expireAt: admin.firestore.FieldValue.delete(),
      });
      return true;
    }
    const creatorUid = data.creatorUid || data.creatorId;
    if (!creatorUid) return false;

    t.update(ref, {
      status: 'available',
      releasedAt: serverTS(),
      updatedAt: serverTS(),
      expireAt: admin.firestore.FieldValue.delete(),
    });
    t.set(db.collection('creator_balances').doc(creatorUid), {
      currency: data.currency || 'USD',
      pendingMinor: admin.firestore.FieldValue.increment(-amountMinor),
      availableMinor: admin.firestore.FieldValue.increment(amountMinor),
      updatedAt: serverTS(),
      projectionVersion: admin.firestore.FieldValue.increment(1),
    }, { merge: true });

    const journalRef = db.collection('financial_journals').doc();
    t.set(journalRef, {
      transactionId: entryId,
      eventType: 'creator_earning_release',
      currency: data.currency || 'USD',
      status: 'posted',
      amountMinor,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: entryId,
      eventType: 'creator_earning_release',
      account: `creator:${creatorUid}:pending`,
      direction: 'debit',
      amountMinor,
      currency: data.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: entryId,
      eventType: 'creator_earning_release',
      account: `creator:${creatorUid}:available`,
      direction: 'credit',
      amountMinor,
      currency: data.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    return true;
  });
}

async function releaseDueEarningsForUser(uid, limit = 100) {
  const pageSize = Math.min(Math.max(limit, 1), 100);
  const now = new Date();
  let released = 0;
  let lastDoc = null;
  for (let page = 0; page < 5; page += 1) {
    let q = db.collection('creator_earnings_ledger')
      .where('creatorId', '==', uid)
      .where('status', '==', 'pending')
      .where('availableAt', '<=', now)
      .orderBy('availableAt', 'asc')
      .limit(pageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;
    let pageReleased = 0;
    for (const doc of snap.docs) {
      if (await releaseEarning(doc.id)) {
        released += 1;
        pageReleased += 1;
      }
    }
    if (snap.size < pageSize || pageReleased === 0) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  return released;
}

module.exports.releaseCreatorEarnings = functions.pubsub.schedule('every 10 minutes').onRun(async () => {
  const pageSize = 200;
  const now = new Date();
  let released = 0;
  let lastDoc = null;
  for (let page = 0; page < 10; page += 1) {
    let q = db.collection('creator_earnings_ledger')
      .where('status', '==', 'pending')
      .where('availableAt', '<=', now)
      .orderBy('availableAt', 'asc')
      .limit(pageSize);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;
    let pageReleased = 0;
    for (const doc of snap.docs) {
      if (await releaseEarning(doc.id)) {
        released += 1;
        pageReleased += 1;
      }
    }
    if (snap.size < pageSize || pageReleased === 0) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  if (released > 0) logger.info('Creator earnings released', { released });
  return null;
});

module.exports.getCreatorCashBalance = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getCreatorCashBalance', 30, 60000);
  await releaseDueEarningsForUser(uid, 50);
  const snap = await db.collection('creator_balances').doc(uid).get();
  const d = snap.exists ? snap.data() : {};
  return {
    success: true,
    currency: d.currency || 'USD',
    pendingMinor: Math.max(0, Math.round(Number(d.pendingMinor) || 0)),
    availableMinor: Math.max(0, Math.round(Number(d.availableMinor) || 0)),
    heldMinor: Math.max(0, Math.round(Number(d.heldMinor) || 0)),
    paidMinor: Math.max(0, Math.round(Number(d.paidMinor) || 0)),
    lifetimeEarnedMinor: Math.max(0, Math.round(Number(d.lifetimeEarnedMinor) || 0)),
    minPayoutMinor: MIN_CREATOR_PAYOUT_MINOR,
    maxPayoutMinor: MAX_CREATOR_PAYOUT_MINOR,
    supportedCurrencies: CREATOR_PAYOUT_CURRENCIES,
  };
});

module.exports.requestCreatorPayout = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  if (!(await isFlagEnabled('monetization.creator_payouts'))) {
    throw new functions.https.HttpsError('unavailable', 'Creator payouts are temporarily paused for financial review.');
  }
  await checkRateLimit(uid, 'requestCreatorPayout', 3, 60000);
  // The client wallet gate is UX; the payout path must enforce creator
  // standing itself (same check as onboarding).
  const standingSnap = await db.collection('users').doc(uid).get();
  if (!standingSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
  const userData = standingSnap.data();
  const caps = getCreatorCapabilities(userData);
  if (!caps.canWithdraw) {
    throw new functions.https.HttpsError('failed-precondition', 'Withdrawals are not unlocked for this account yet.');
  }

  const amountMinor = Math.round(Number(data?.amountMinor));
  const currency = String(data?.currency || 'USD').toUpperCase();
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw new functions.https.HttpsError('invalid-argument', 'amountMinor must be a positive integer.');
  }
  if (!CREATOR_PAYOUT_CURRENCIES.includes(currency)) {
    throw new functions.https.HttpsError('invalid-argument', `Unsupported payout currency: ${currency}.`);
  }
  if (amountMinor < MIN_CREATOR_PAYOUT_MINOR) {
    throw new functions.https.HttpsError('invalid-argument', `Minimum payout is ${MIN_CREATOR_PAYOUT_MINOR} minor units.`);
  }
  if (amountMinor > MAX_CREATOR_PAYOUT_MINOR) {
    throw new functions.https.HttpsError('invalid-argument', `Maximum payout is ${MAX_CREATOR_PAYOUT_MINOR} minor units.`);
  }

  const [privateSnap, payoutSettings] = await Promise.all([
    db.collection('users_private').doc(uid).get(),
    db.collection('payout_settings').doc(uid).get(),
  ]);
  const privateData = privateSnap.exists ? privateSnap.data() : {};
  const settingsData = payoutSettings.exists ? payoutSettings.data() : {};
  if (privateData.payoutHold === true) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Payouts are on hold while a payment dispute or refund shortfall is reviewed.'
    );
  }
  const destinationAccountId = settingsData.stripeAccountId || privateData.stripeAccountId || null;
  if (!destinationAccountId || settingsData.payoutsEnabled !== true || settingsData.status !== 'ready') {
    throw new functions.https.HttpsError('failed-precondition', 'Payout onboarding is not complete.');
  }

  const rawKey = String(data?.idempotencyKey || '').trim() || `payout_${uid}_${crypto.randomUUID()}`;
  const key = rawKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    || `payout_${uid}_${crypto.randomUUID()}`;
  const payoutRef = db.collection('creator_payouts').doc(`payout_${key}`);

  const result = await db.runTransaction(async (t) => {
    const existing = await t.get(payoutRef);
    if (existing.exists) {
      const prior = existing.data();
      if (prior.creatorId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another creator.');
      }
      if (Number(prior.amountMinor) !== amountMinor || String(prior.currency || 'USD').toUpperCase() !== currency) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'This idempotency key was already used for a different payout.'
        );
      }
      return { ...prior, id: existing.id, duplicate: true };
    }

    // Re-read the hold inside the transaction: a dispute/refund hold written
    // concurrently with the pre-check must conflict and abort this payout.
    const holdSnap = await t.get(db.collection('users_private').doc(uid));
    if (holdSnap.data()?.payoutHold === true) {
      throw new functions.https.HttpsError('failed-precondition', 'Payouts are on hold.');
    }
    const balanceRef = db.collection('creator_balances').doc(uid);
    const balanceSnap = await t.get(balanceRef);
    const balance = balanceSnap.exists ? balanceSnap.data() : {};
    if (String(balance.currency || 'USD').toUpperCase() !== currency) {
      throw new functions.https.HttpsError('failed-precondition', 'Payout currency does not match the earnings currency.');
    }
    const availableMinor = Math.max(0, Math.round(Number(balance.availableMinor) || 0));
    if (availableMinor < amountMinor) {
      throw new functions.https.HttpsError('failed-precondition', 'Insufficient available creator earnings.');
    }

    t.set(balanceRef, {
      availableMinor: admin.firestore.FieldValue.increment(-amountMinor),
      heldMinor: admin.firestore.FieldValue.increment(amountMinor),
      updatedAt: serverTS(),
      projectionVersion: admin.firestore.FieldValue.increment(1),
    }, { merge: true });

    const payout = {
      creatorId: uid,
      amountMinor,
      currency,
      status: 'pending_review',
      provider: 'stripe',
      destinationAccountId,
      idempotencyKey: key,
      requestedAt: serverTS(),
      createdAt: serverTS(),
      updatedAt: serverTS(),
      schemaVersion: 1,
    };
    t.set(payoutRef, payout);

    const journalRef = db.collection('financial_journals').doc();
    t.set(journalRef, {
      transactionId: payoutRef.id,
      eventType: 'creator_payout_request',
      currency,
      status: 'posted',
      amountMinor,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutRef.id,
      eventType: 'creator_payout_request',
      account: `creator:${uid}:available`,
      direction: 'debit',
      amountMinor,
      currency,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutRef.id,
      eventType: 'creator_payout_request',
      account: `creator:${uid}:held`,
      direction: 'credit',
      amountMinor,
      currency,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    return { ...payout, id: payoutRef.id };
  });

  return { success: true, payout: result };
});

module.exports.adminListCreatorPayouts = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, [
    'finance_viewer',
    'payout_reviewer',
    'financial_admin',
    'super_admin',
  ]);
  await checkRateLimit(adminUid, 'adminListCreatorPayouts', 30, 60000);
  const limit = Math.min(Math.max(Number(data?.limit) || 100, 1), 200);
  const status = String(data?.status || 'awaiting');
  let query = db.collection('creator_payouts').orderBy('createdAt', 'desc').limit(limit);
  if (status === 'awaiting') query = db.collection('creator_payouts')
    .where('status', 'in', ['pending', 'pending_review'])
    .orderBy('createdAt', 'desc').limit(limit);
  else if (status !== 'all') query = db.collection('creator_payouts')
    .where('status', '==', status)
    .orderBy('createdAt', 'desc').limit(limit);
  const snap = await query.get();
  return {
    success: true,
    payouts: snap.docs.map((d) => {
      const row = d.data();
      return {
        id: d.id,
        ...row,
        requestedAt: row.requestedAt?.toDate ? row.requestedAt.toDate().toISOString() : null,
        createdAt: row.createdAt?.toDate ? row.createdAt.toDate().toISOString() : null,
      };
    }),
  };
});

module.exports.getCreatorPayouts = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getCreatorPayouts', 30, 60000);
  const limit = Math.min(Math.max(Number(data?.limit) || 25, 1), 100);
  const snap = await db.collection('creator_payouts')
    .where('creatorId', '==', uid)
    .orderBy('createdAt', 'desc')
    .limit(limit)
    .get();
  return {
    success: true,
    payouts: snap.docs.map((d) => {
      const row = d.data();
      return {
        id: d.id,
        ...row,
        requestedAt: row.requestedAt?.toDate ? row.requestedAt.toDate().toISOString() : null,
        createdAt: row.createdAt?.toDate ? row.createdAt.toDate().toISOString() : null,
      };
    }),
  };
});

module.exports.approveCreatorPayout = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  if (!(await isFlagEnabled('monetization.creator_payouts'))) {
    throw new functions.https.HttpsError('failed-precondition', 'Creator payouts are currently paused by feature flag monetization.creator_payouts.');
  }
  const payoutId = String(data?.payoutId || '').trim();
  if (!payoutId) throw new functions.https.HttpsError('invalid-argument', 'payoutId is required.');

  const payoutRef = db.collection('creator_payouts').doc(payoutId);
  const payoutSnap = await payoutRef.get();
  if (!payoutSnap.exists) throw new functions.https.HttpsError('not-found', 'Payout not found.');
  const payout = payoutSnap.data();
  if (payout.creatorId === adminUid) {
    throw new functions.https.HttpsError(
      'permission-denied',
      'Separation of duties: admins cannot approve or reject their own creator payout.'
    );
  }
  if (payout.status === 'paid') return { success: true, payout: { id: payoutId, ...payout } };
  if (!['pending', 'pending_review', 'processing'].includes(payout.status)) {
    throw new functions.https.HttpsError('failed-precondition', `Payout is ${payout.status}.`);
  }

  // Claim the payout before calling Stripe so a concurrent reject cannot return
  // the held funds to the creator while a transfer is already in flight.
  let claimedHere = false;
  if (payout.status !== 'processing') {
    const claimed = await db.runTransaction(async (t) => {
      const fresh = await t.get(payoutRef);
      if (!fresh.exists) throw new functions.https.HttpsError('not-found', 'Payout not found.');
      const current = fresh.data();
      if (current.status === 'paid') return false;
      if (!['pending', 'pending_review'].includes(current.status)) {
        throw new functions.https.HttpsError('failed-precondition', `Payout is ${current.status}.`);
      }
      t.update(payoutRef, {
        status: 'processing',
        processingBy: adminUid,
        processingStartedAt: serverTS(),
        updatedAt: serverTS(),
      });
      return true;
    });
    if (!claimed) return { success: true, payout: { id: payoutId, status: 'paid' } };
    claimedHere = true;
  }

  // A pre-transfer failure must release the claim, or a hold/configuration
  // problem leaves the payout stuck in `processing` where it can neither be
  // approved nor rejected and the held funds never move.
  const releaseClaim = async (message) => {
    if (!claimedHere) return;
    await payoutRef.update({
      status: payout.status === 'pending_review' ? 'pending_review' : 'pending',
      processingBy: admin.firestore.FieldValue.delete(),
      processingStartedAt: admin.firestore.FieldValue.delete(),
      processingError: message,
      updatedAt: serverTS(),
    });
  };

  const stripe = getStripe();
  if (!stripe) {
    await releaseClaim('Stripe is not configured.');
    throw new functions.https.HttpsError('failed-precondition', 'Stripe is not configured.');
  }
  const [privateSnap, settingsSnap, balanceCheckSnap, taxSnap] = await Promise.all([
    db.collection('users_private').doc(payout.creatorId).get(),
    db.collection('payout_settings').doc(payout.creatorId).get(),
    db.collection('creator_balances').doc(payout.creatorId).get(),
    db.collection('creator_tax_profiles').doc(payout.creatorId).get(),
  ]);
  const privateData = privateSnap.data() || {};
  const settingsData = settingsSnap.data() || {};
  const balanceCheck = balanceCheckSnap.data() || {};
  const taxData = taxSnap.exists ? (taxSnap.data() || {}) : null;
  if (taxData && (taxData.taxFormStatus === 'rejected' || taxData.payoutJurisdictionSupported === false)) {
    const message = 'Creator tax profile or payout jurisdiction is not eligible for settlement.';
    await releaseClaim(message);
    throw new functions.https.HttpsError('failed-precondition', message);
  }
  if (
    Number(balanceCheck.pendingMinor || 0) < 0 ||
    Number(balanceCheck.availableMinor || 0) < 0 ||
    Number(balanceCheck.heldMinor || 0) < 0
  ) {
    const message = 'Creator ledger anomaly detected (negative balance). Resolve reconciliation before payout.';
    await releaseClaim(message);
    throw new functions.https.HttpsError('failed-precondition', message);
  }
  if (privateData.payoutHold === true) {
    const message = 'This creator has a payout hold while a payment dispute or refund shortfall is reviewed.';
    await releaseClaim(message);
    throw new functions.https.HttpsError('failed-precondition', message);
  }
  if (settingsData.status === 'disconnected' || settingsData.payoutsEnabled === false) {
    const message = 'The creator payout account is not ready.';
    await releaseClaim(message);
    throw new functions.https.HttpsError('failed-precondition', message);
  }
  // Pay the account snapshotted on the request; a later payout-account swap
  // must not redirect an already-reviewed payout.
  const destination = payout.destinationAccountId
    || settingsData.stripeAccountId
    || privateData.stripeAccountId;
  if (!destination) {
    const message = 'Creator has no connected payout account.';
    await releaseClaim(message);
    throw new functions.https.HttpsError('failed-precondition', message);
  }

  let transfer;
  try {
    transfer = await stripe.transfers.create({
      amount: payout.amountMinor,
      currency: String(payout.currency || 'USD').toLowerCase(),
      destination,
      metadata: { payoutId, creatorId: payout.creatorId },
    }, { idempotencyKey: `payout_${payoutId}` });
  } catch (err) {
    logger.error('Creator payout transfer failed', { payoutId, error: err.message });
    // A Stripe request rejection means no transfer was created, so the claim
    // can safely go back to review. A network/API error is ambiguous (the
    // transfer may exist); keep the claim so a reject cannot return held funds
    // while a retry of the same idempotent transfer still pays out.
    const definiteRejection = err?.type === 'StripeInvalidRequestError' || err?.type === 'StripeCardError';
    await payoutRef.update({
      ...(definiteRejection && claimedHere
        ? {
            status: payout.status === 'pending_review' ? 'pending_review' : 'pending',
            processingBy: admin.firestore.FieldValue.delete(),
            processingStartedAt: admin.firestore.FieldValue.delete(),
          }
        : {}),
      processingError: String(err.message || '').slice(0, 500),
      updatedAt: serverTS(),
    }).catch((resetErr) => {
      logger.error('Creator payout processing reset failed', { payoutId, error: resetErr.message });
    });
    throw new functions.https.HttpsError('internal', 'The payout provider rejected the transfer.');
  }

  await db.runTransaction(async (t) => {
    const fresh = await t.get(payoutRef);
    if (!fresh.exists) throw new functions.https.HttpsError('not-found', 'Payout not found.');
    const freshData = fresh.data();
    if (freshData.status === 'paid') return;
    if (freshData.status !== 'processing') {
      throw new functions.https.HttpsError('failed-precondition', `Payout is ${freshData.status}.`);
    }

    t.update(payoutRef, {
      status: 'paid',
      providerTransferId: transfer.id,
      paidAt: serverTS(),
      approvedBy: adminUid,
      updatedAt: serverTS(),
    });
    t.set(db.collection('creator_balances').doc(payout.creatorId), {
      heldMinor: admin.firestore.FieldValue.increment(-payout.amountMinor),
      paidMinor: admin.firestore.FieldValue.increment(payout.amountMinor),
      updatedAt: serverTS(),
      projectionVersion: admin.firestore.FieldValue.increment(1),
    }, { merge: true });

    const journalRef = db.collection('financial_journals').doc();
    t.set(journalRef, {
      transactionId: payoutId,
      eventType: 'creator_payout_paid',
      currency: payout.currency || 'USD',
      status: 'posted',
      amountMinor: payout.amountMinor,
      providerTransferId: transfer.id,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutId,
      eventType: 'creator_payout_paid',
      account: `creator:${payout.creatorId}:held`,
      direction: 'debit',
      amountMinor: payout.amountMinor,
      currency: payout.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutId,
      eventType: 'creator_payout_paid',
      account: `creator:${payout.creatorId}:paid`,
      direction: 'credit',
      amountMinor: payout.amountMinor,
      currency: payout.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('moderation_logs').doc(), {
      action: 'creator_payout_paid',
      adminId: adminUid,
      payoutId,
      creatorId: payout.creatorId,
      amountMinor: payout.amountMinor,
      currency: payout.currency || 'USD',
      providerTransferId: transfer.id,
      createdAt: serverTS(),
    });
  });

  return { success: true, payoutId, providerTransferId: transfer.id };
});

module.exports.rejectCreatorPayout = functions.https.onCall(callableOptions(), async (data, context) => {
  const { uid: adminUid } = await assertAdminRole(context, ['payout_reviewer', 'financial_admin', 'super_admin']);
  const payoutId = String(data?.payoutId || '').trim();
  if (!payoutId) throw new functions.https.HttpsError('invalid-argument', 'payoutId is required.');
  const reason = String(data?.reason || '').trim().slice(0, 500);

  const payoutRef = db.collection('creator_payouts').doc(payoutId);
  await db.runTransaction(async (t) => {
    const snap = await t.get(payoutRef);
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Payout not found.');
    const payout = snap.data();
    if (payout.creatorId === adminUid) {
      throw new functions.https.HttpsError(
        'permission-denied',
        'Separation of duties: admins cannot approve or reject their own creator payout.'
      );
    }
    if (payout.status === 'rejected') return;
    if (payout.status === 'paid') throw new functions.https.HttpsError('failed-precondition', 'A paid payout cannot be rejected.');
    if (!['pending', 'pending_review'].includes(payout.status)) {
      throw new functions.https.HttpsError('failed-precondition', `Payout is ${payout.status}.`);
    }
    t.update(payoutRef, {
      status: 'rejected',
      rejectionReason: reason || null,
      rejectedBy: adminUid,
      updatedAt: serverTS(),
    });
    t.set(db.collection('creator_balances').doc(payout.creatorId), {
      heldMinor: admin.firestore.FieldValue.increment(-payout.amountMinor),
      availableMinor: admin.firestore.FieldValue.increment(payout.amountMinor),
      updatedAt: serverTS(),
      projectionVersion: admin.firestore.FieldValue.increment(1),
    }, { merge: true });
    const journalRef = db.collection('financial_journals').doc();
    t.set(journalRef, {
      transactionId: payoutId,
      eventType: 'creator_payout_rejected',
      currency: payout.currency || 'USD',
      status: 'posted',
      amountMinor: payout.amountMinor,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutId,
      eventType: 'creator_payout_rejected',
      account: `creator:${payout.creatorId}:held`,
      direction: 'debit',
      amountMinor: payout.amountMinor,
      currency: payout.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('financial_journal_entries').doc(), {
      journalId: journalRef.id,
      transactionId: payoutId,
      eventType: 'creator_payout_rejected',
      account: `creator:${payout.creatorId}:available`,
      direction: 'credit',
      amountMinor: payout.amountMinor,
      currency: payout.currency || 'USD',
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    t.set(db.collection('moderation_logs').doc(), {
      action: 'creator_payout_rejected',
      adminId: adminUid,
      payoutId,
      creatorId: payout.creatorId,
      amountMinor: payout.amountMinor,
      reason: reason || null,
      createdAt: serverTS(),
    });
  });
  return { success: true, payoutId };
});

// ---------------------------------------------------------------------------
// Direct creator tip (profile / space / post author without a gift document)
// ---------------------------------------------------------------------------


module.exports.sendCreatorTip = functions.https.onCall(callableOptions(), async (data, context) => {
  const senderUid = getUserIdFromContext(context);
  if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
    throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
  }
  const recipientUid = String(data?.recipientUid || '').trim();
  const coinUnits = Math.floor(Number(data?.amount));
  const contextType = String(data?.contextType || 'profile').slice(0, 40);
  const contextId = data?.contextId ? String(data.contextId).slice(0, 200) : null;
  const message = typeof data?.message === 'string' ? data.message.trim().slice(0, 300) : '';
  if (!recipientUid) throw new functions.https.HttpsError('invalid-argument', 'recipientUid is required.');
  if (!Number.isFinite(coinUnits) || coinUnits <= 0 || coinUnits > 100000) {
    throw new functions.https.HttpsError('invalid-argument', 'amount must be between 1 and 100000 coins.');
  }
  if (recipientUid === senderUid) {
    throw new functions.https.HttpsError('invalid-argument', 'You cannot tip yourself.');
  }
  await checkRateLimit(senderUid, 'sendCreatorTip', 20, 60000);

  const rawKey = String(data?.idempotencyKey || '').trim() || `tip_${senderUid}_${recipientUid}_${crypto.randomUUID()}`;
  const key = rawKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    || `tip_${senderUid}_${recipientUid}_${crypto.randomUUID()}`;
  const tipRef = db.collection('creator_tips').doc(`tip_${key}`);

  const result = await db.runTransaction(async (t) => {
    const existing = await t.get(tipRef);
    if (existing.exists) {
      const prior = existing.data();
      if (prior.senderId !== senderUid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another sender.');
      }
      if (prior.recipientId !== recipientUid || Number(prior.coinUnits) !== coinUnits) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'This idempotency key was already used for a different tip.'
        );
      }
      return { ...prior, id: existing.id, duplicate: true };
    }
    await assertGiftPolicyAllowed(recipientUid, senderUid, { transaction: t });
    // A Space tip must move the Space's running total. The client cannot write
    // `tipsTotalCoins` (the host-only update rule forbids it), so this is the
    // only writer; without it the total stayed at its seeded 0 forever.
    let spaceRef = null;
    if (contextType === 'space' && contextId) {
      spaceRef = db.collection('spaces').doc(contextId);
      const spaceSnap = await t.get(spaceRef);
      if (!spaceSnap.exists) {
        throw new functions.https.HttpsError('not-found', 'Space not found.');
      }
      const space = spaceSnap.data() || {};
      const participantIds = new Set([
        space.hostId,
        space.host?.id,
        ...(Array.isArray(space.speakers) ? space.speakers.map((sp) => sp?.id || sp?.uid) : []),
        ...(Array.isArray(space.listeners) ? space.listeners.map((l) => l?.id || l?.uid) : []),
        ...(Array.isArray(space.participants) ? space.participants : []),
      ].filter(Boolean));
      if (!participantIds.has(recipientUid)) {
        throw new functions.https.HttpsError('invalid-argument', 'The tip recipient is not in this Space.');
      }
    }
    const settlement = await settlePurchasedGift(t, {
      senderUid,
      recipientUid,
      coinUnits,
      sourceType: 'creator_tip',
      sourceId: tipRef.id,
      idempotencyKey: key,
      metadata: { contextType, contextId, message },
    });
    const tip = {
      senderId: senderUid,
      recipientId: recipientUid,
      coinUnits,
      allocatedValueMinor: settlement.eligibleValueMinor,
      creatorEarningsMinor: settlement.creatorShareMinor,
      platformRevenueMinor: settlement.platformShareMinor,
      currency: settlement.currency,
      creatorShareRate: settlement.creatorShareRate,
      rateVersion: settlement.rateVersion,
      contextType,
      contextId,
      message,
      financialStatus: 'settled',
      createdAt: serverTS(),
      idempotencyKey: key,
    };
    t.set(tipRef, tip);
    if (spaceRef) {
      t.update(spaceRef, {
        tipsTotalCoins: admin.firestore.FieldValue.increment(coinUnits),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    return { ...tip, id: tipRef.id, newBalance: settlement.newBalance };
  });

  // The recipient must learn about a tip even when the sender's client closed
  // right after the debit. This is a server-proved event, so it writes the
  // trusted `tip_received` notice rather than a client-callable social type.
  try {
    const senderSnap = await db.collection('users').doc(senderUid).get();
    const senderData = senderSnap.exists ? (senderSnap.data() || {}) : {};
    const senderName = senderData.displayName || senderData.username || `user ${senderUid.slice(0, 6)}`;
    let actionUrl = '/wallet';
    if (contextType === 'post' && contextId) actionUrl = `/post/${contextId}`;
    else if ((contextType === 'video' || contextType === 'spark') && contextId) actionUrl = `/sparks/${contextId}`;
    else if (contextType === 'space' && contextId) actionUrl = `/spaces/${contextId}`;
    else if (contextType === 'message' && contextId) actionUrl = `/messages/${contextId}`;
    else if (contextType === 'profile') actionUrl = `/profile/${recipientUid}`;
    // A coin transfer or gift lands in the recipient's wallet; the sender's
    // profile is not where the received value lives.
    else if (contextType === 'coin_send' || contextType === 'gift') actionUrl = '/wallet';
    await writeNotification(recipientUid, {
      id: `tip_${tipRef.id}`,
      type: 'tip_received',
      senderId: senderUid,
      senderName,
      title: 'You received a tip',
      message: `${senderName} sent you ${coinUnits.toLocaleString()} coins`,
      actionUrl,
      metadata: {
        amount: coinUnits,
        contextType,
        contextId,
        ...(contextType === 'post' && contextId ? { postId: contextId } : {}),
        ...((contextType === 'video' || contextType === 'spark') && contextId ? { videoId: contextId } : {}),
      },
    });
  } catch (notifyErr) {
    logger.warn('Tip notification failed', { recipientUid, senderUid, error: notifyErr?.message });
  }

  return { success: true, tip: result };
});

// ---------------------------------------------------------------------------
// User billing history (purchased vs promotional breakdown, receipts, invoices)
// & non-sensitive Creator Tax Profile declarations
// ---------------------------------------------------------------------------

function toIsoSafe(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
  if (ts instanceof Date) return ts.toISOString();
  if (typeof ts === 'string') return ts;
  return null;
}

module.exports.getUserBillingHistory = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getUserBillingHistory', 30, 60000);

  const [
    privateSnap,
    publicSnap,
    allocSnap,
    ordersSnap,
    subSnap,
    invoiceSnap,
    taxSnap,
    videoPurchaseSnap,
    eventTicketSnap,
    marketplaceOrderSnap,
  ] = await Promise.all([
    db.collection('users_private').doc(uid).get(),
    db.collection('users').doc(uid).get(),
    (async () => {
      const rows = [];
      let cursor = null;
      for (;;) {
        let query = db.collection('coin_allocations').where('uid', '==', uid).limit(500);
        if (cursor) query = query.startAfter(cursor);
        const snap = await query.get();
        snap.docs.forEach((d) => rows.push(d));
        if (snap.size < 500) break;
        cursor = snap.docs[snap.docs.length - 1];
      }
      return { docs: rows };
    })(),
    db.collection('payment_orders')
      .where('uid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(30)
      .get()
      .catch(() => db.collection('payment_orders').where('uid', '==', uid).limit(30).get()),
    db.collection('subscriptions').doc(uid).get(),
    db.collection('platform_revenue')
      .where('userId', '==', uid)
      .where('type', '==', 'subscription_invoice')
      .orderBy('createdAt', 'desc')
      .limit(20)
      .get()
      .catch(() => db.collection('platform_revenue').where('userId', '==', uid).limit(40).get()),
    db.collection('creator_tax_profiles').doc(uid).get(),
    // Paid-content entitlements are bounded, owner-scoped reads. No orderBy:
    // the sort happens in memory so these queries need no new composite index.
    db.collection('video_purchases').where('userId', '==', uid).limit(30).get()
      .catch((err) => {
        logger.warn('Billing history: Spark purchases unavailable', { uid, error: err?.message });
        return { docs: [] };
      }),
    db.collection('event_tickets').where('userId', '==', uid).limit(30).get()
      .catch((err) => {
        logger.warn('Billing history: event tickets unavailable', { uid, error: err?.message });
        return { docs: [] };
      }),
    db.collection('orders').where('buyerId', '==', uid).limit(30).get()
      .catch((err) => {
        logger.warn('Billing history: marketplace orders unavailable', { uid, error: err?.message });
        return { docs: [] };
      }),
  ]);

  const priv = privateSnap.exists ? (privateSnap.data() || {}) : {};
  const pub = publicSnap.exists ? (publicSnap.data() || {}) : {};
  const rawCoins = priv.coins !== undefined ? Number(priv.coins) : Number(pub.coins || 0);
  const rawLocked = priv.lockedCoins !== undefined ? Number(priv.lockedCoins) : Number(pub.lockedCoins || 0);
  const totalCoins = Math.max(0, Math.round(rawCoins || 0));
  const lockedCoins = Math.max(0, Math.round(rawLocked || 0));
  const spendableCoins = Math.max(0, totalCoins - lockedCoins);

  let purchasedAllocatedCoins = 0;
  let purchasedRemainingValueMinor = 0;
  for (const d of allocSnap.docs || []) {
    const row = d.data() || {};
    const rem = Math.max(0, Math.round(Number(row.remainingCoins) || 0));
    if (rem <= 0) continue;
    purchasedAllocatedCoins += rem;
    purchasedRemainingValueMinor += allocationValue(d);
  }
  const promotionalOrUnallocatedCoins = Math.max(0, totalCoins - purchasedAllocatedCoins);

  const paymentOrders = (ordersSnap.docs || [])
    .map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        productId: row.productId || null,
        productType: row.productType || 'coin_package',
        provider: row.provider || 'stripe',
        storefront: row.storefront || 'web',
        currency: String(row.currency || 'USD').toUpperCase(),
        amountMinor: asMinor(row.amountMinor),
        taxMinor: asMinor(row.taxMinor),
        feeMinor: asMinor(row.feeMinor),
        netSettledMinor: asMinor(row.netSettledMinor),
        status: row.status || 'unknown',
        createdAt: toIsoSafe(row.createdAt),
        verifiedAt: toIsoSafe(row.verifiedAt),
      };
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 30);

  const subscriptionInvoices = (invoiceSnap.docs || [])
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .filter((row) => row.type === 'subscription_invoice')
    .map((row) => ({
      id: row.id,
      invoiceId: row.invoiceId || row.id,
      tier: row.tier || null,
      currency: String(row.currency || 'USD').toUpperCase(),
      grossCents: asMinor(row.grossCents),
      taxCents: asMinor(row.taxCents),
      billingReason: row.billingReason || null,
      createdAt: toIsoSafe(row.createdAt),
    }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 20);

  const contentPurchases = [
    ...(videoPurchaseSnap.docs || []).map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        kind: 'spark',
        title: row.title || 'Paid Spark',
        amountCoins: Math.max(0, Math.round(Number(row.price) || 0)),
        status: 'unlocked',
        createdAt: toIsoSafe(row.createdAt),
        href: row.videoId || row.postId ? `/sparks/${row.videoId || row.postId}` : null,
      };
    }),
    ...(eventTicketSnap.docs || []).map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        kind: 'event_ticket',
        title: row.eventTitle || 'Event ticket',
        amountCoins: Math.max(0, Math.round(Number(row.coinsPaid) || 0)),
        status: row.status || 'active',
        createdAt: toIsoSafe(row.createdAt),
        href: row.eventId ? `/event/${row.eventId}` : null,
      };
    }),
    ...(marketplaceOrderSnap.docs || []).map((d) => {
      const row = d.data() || {};
      return {
        id: d.id,
        kind: 'marketplace',
        title: row.productTitle || row.product?.title || 'Marketplace purchase',
        amountCoins: Math.max(0, Math.round(Number(row.amountPaidCoins) || 0)),
        status: row.status || 'Completed',
        createdAt: toIsoSafe(row.purchasedAt || row.createdAt),
        href: '/marketplace',
      };
    }),
  ]
    .filter((row) => row.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 30);

  const subData = subSnap.exists ? (subSnap.data() || {}) : null;
  const taxData = taxSnap.exists ? (taxSnap.data() || {}) : null;

  return {
    success: true,
    walletBreakdown: {
      totalCoins,
      lockedCoins,
      spendableCoins,
      purchasedAllocatedCoins,
      purchasedRemainingValueMinor,
      promotionalOrUnallocatedCoins,
    },
    subscription: subData
      ? {
          status: subData.status || 'inactive',
          tier: subData.tier || null,
          cancelAtPeriodEnd: Boolean(subData.cancelAtPeriodEnd),
          currentPeriodEnd: toIsoSafe(subData.currentPeriodEnd),
          lastFailedInvoice: subData.lastFailedInvoice || null,
          lastPaymentFailedAt: toIsoSafe(subData.lastPaymentFailedAt),
        }
      : null,
    paymentOrders,
    subscriptionInvoices,
    contentPurchases,
    // Each list is a bounded page. Say so rather than letting a capped list
    // read as the buyer's complete billing history.
    billingHistoryTruncated: {
      paymentOrders: (ordersSnap.docs || []).length >= 30,
      subscriptionInvoices: (invoiceSnap.docs || []).length >= 20,
      contentPurchases: (videoPurchaseSnap.docs || []).length >= 30
        || (eventTicketSnap.docs || []).length >= 30
        || (marketplaceOrderSnap.docs || []).length >= 30,
    },
    creatorTaxProfile: taxData
      ? {
          taxCountry: taxData.taxCountry || null,
          classification: taxData.classification || null,
          taxFormStatus: taxData.taxFormStatus || 'unverified',
          legalEntityName: taxData.legalEntityName || '',
          payoutJurisdictionSupported: Boolean(taxData.payoutJurisdictionSupported),
          payoutCurrency: taxData.payoutCurrency || null,
          updatedAt: toIsoSafe(taxData.updatedAt),
        }
      : null,
  };
});

module.exports.updateCreatorTaxProfile = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateCreatorTaxProfile', 10, 60000);

  const payload = data && typeof data === 'object' ? data : {};
  if ('ssn' in payload || 'tin' in payload || 'ein' in payload || 'taxId' in payload || 'passportNumber' in payload) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Raw government tax identification numbers are never stored in Arvdoul. Complete tax identity verification directly through Stripe Connect.'
    );
  }

  const countryCode = normalizeCountryCode(payload.countryCode || payload.taxCountry);
  if (!countryCode) {
    throw new functions.https.HttpsError('invalid-argument', 'A valid 2-letter ISO country code is required.');
  }

  const classification = String(payload.classification || '').trim();
  if (!CREATOR_TAX_CLASSIFICATIONS[classification]) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid creator tax classification is required.');
  }

  const taxFormStatus = String(payload.taxFormStatus || 'declared').trim();
  if (!TAX_DECLARATION_STATUSES.includes(taxFormStatus)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid tax declaration status.');
  }

  const legalEntityName = String(payload.legalEntityName || '').trim().slice(0, 120);
  const jurisdiction = validatePayoutJurisdiction(countryCode);

  const profilePatch = {
    userId: uid,
    taxCountry: countryCode,
    classification,
    taxFormStatus,
    legalEntityName,
    payoutJurisdictionSupported: jurisdiction.allowed,
    payoutCurrency: jurisdiction.currency || null,
    jurisdictionGuidance: jurisdiction.guidance || null,
    updatedAt: serverTS(),
  };

  await Promise.all([
    db.collection('creator_tax_profiles').doc(uid).set(profilePatch, { merge: true }),
    db.collection('payout_settings').doc(uid).set({
      countryCode,
      payoutCurrency: jurisdiction.currency || null,
      taxCountry: countryCode,
      taxClassification: classification,
      taxDeclarationStatus: taxFormStatus,
      updatedAt: serverTS(),
    }, { merge: true }),
  ]);

  return {
    success: true,
    creatorTaxProfile: {
      ...profilePatch,
      updatedAt: new Date().toISOString(),
    },
    jurisdiction,
  };
});
