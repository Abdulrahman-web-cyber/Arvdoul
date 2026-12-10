// functions/monetization.js — monetization engine
//
// Double-entry ledger, wallet locking, sharded rate limiting, and idempotent
// Stripe payouts behind a distributed lock. Cloud Tasks push with retry
// config, velocity and new-account abuse detection, self-gift / collusion
// detection, an incremental O(1) coin-supply aggregate, scheduled coin audit
// via counter diff, stuck-lock recovery, and a Stripe webhook for
// subscription events.
//
// Required composite indexes (create in Firebase Console):
// ads: active ASC, startDate ASC, endDate ASC, placements ARRAY, priority DESC
// coin_transactions: userId ASC, createdAt DESC
// ledger_entries: debitAccount ASC, creditAccount ASC, createdAt DESC
// withdrawal_requests: status ASC, createdAt ASC
// ad_impressions: userId ASC, timestamp ASC
// fraud_limits: __system__ TTL field = expireAt
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { logger } = require('./logger');
const Stripe = require('stripe');
const { v4: uuidv4 } = require('uuid');
const { enqueuePush } = require('./pushQueue');
const { getUserIdFromContext, getUserEmail, getRuntimeConfig, checkIsAdmin } = require('./auth');
const { settleWithdrawal, STRIPE_PAYOUT_METHODS } = require('./withdrawalSettlement');
const { readCoinBalance, writeCoinBalance, availableFrom } = require('./coinBalance');
const { writeNotification } = require('./notificationWriter');

// ----------------------------------------------------------------------
// CONSTANTS & ENVIRONMENT CONFIG
// ----------------------------------------------------------------------
const MAX_COIN_OPERATION = Number(getRuntimeConfig('MAX_COIN_OPERATION', 'monetization.max_coin_operation', 10000)) || 10000;
const WITHDRAWAL_COOLDOWN_MS = (Number(getRuntimeConfig('WITHDRAWAL_COOLDOWN_HOURS', 'monetization.withdrawal_cooldown_hours', 24)) || 24) * 3600000;
const MAX_DAILY_WITHDRAWAL_REQUESTS = Number(getRuntimeConfig('MAX_DAILY_WITHDRAWAL_REQUESTS', 'monetization.max_daily_withdrawal_requests', 3)) || 3;
const MANUAL_REVIEW_THRESHOLD = Number(getRuntimeConfig('MANUAL_REVIEW_THRESHOLD', 'monetization.manual_review_threshold', 50000)) || 50000;
const SUSPICIOUS_NEW_ACCOUNT_HOURS = 24;
const GIFT_SELF_SEND_FLAG = true;
const MIN_WITHDRAWAL_COINS = Number(getRuntimeConfig('MIN_WITHDRAWAL_COINS', 'monetization.min_withdrawal_coins')) || require('./levelConfig.cjs').MIN_WITHDRAWAL_COINS;
// Per-day coin price of a paid post promotion. Canonical value lives in
// `levelConfig.cjs` (shared with the client preview); the config override stays
// available for an operator to change the rate without a code deploy.
const BOOST_DAILY_RATE = Number(getRuntimeConfig('BOOST_DAILY_RATE', 'app.boost_daily_rate')) ||
  require('./levelConfig.cjs').BOOST_DAILY_RATE_COINS;

// Platform commission on virtual gifts. Creators keep the rest; the split is
// stored on the earnings record so a future rate change does not rewrite
// history. A gift is revenue only if the platform retains a margin.
const GIFT_PLATFORM_FEE_RATE = Number(require('./levelConfig.cjs').GIFT_PLATFORM_FEE_RATE) || 0;
const splitGiftValue = (gross) => {
  const fee = Math.max(0, Math.floor(gross * GIFT_PLATFORM_FEE_RATE));
  return { fee, net: gross - fee };
};

// ----------------------------------------------------------------------
// HELPERS
// ----------------------------------------------------------------------
const generateIdempotencyKey = (providedKey) =>
  (providedKey && typeof providedKey === 'string' && providedKey.length > 0) ? providedKey : uuidv4();

const createFirestoreTransaction = async (updateFn, maxRetries = 5) => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await admin.firestore().runTransaction(updateFn);
    } catch (error) {
      if (attempt === maxRetries) throw error;
      logger.warn('Transaction retry', { attempt, error: error.message });
      await new Promise(r => setTimeout(r, Math.pow(2, attempt) * 100));
    }
  }
};

const logEvent = (type, data) => logger.info(type, data);

const handleError = (err) => {
  if (err instanceof functions.https.HttpsError) return err;
  logger.error('Unhandled error', { error: err.message });
  return new functions.https.HttpsError('internal', err.message || 'Unexpected error');
};

/** Double‑entry ledger: creates two immutable ledger entries (one debit, one credit). */
const createLedgerEntry = (transaction, debitAccount, creditAccount, amount, metadata = {}) => {
  const entriesRef = admin.firestore().collection('ledger_entries');
  const entryId = uuidv4();
  const base = {
    amount,
    metadata,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    transactionId: metadata.transactionId || null,
  };
  transaction.set(entriesRef.doc(`${entryId}_debit`), {
    ...base,
    account: debitAccount,
    type: 'debit',
    linkedEntryId: entryId,
  });
  transaction.set(entriesRef.doc(`${entryId}_credit`), {
    ...base,
    account: creditAccount,
    type: 'credit',
    linkedEntryId: entryId,
  });
};

// ----------------------------------------------------------------------
// SHARDED RATE LIMITER – globally accurate by aggregating all shards
// ----------------------------------------------------------------------
const { checkRateLimit } = require('./rateLimit');
const {
  LEVEL_GATES,
  getCreatorCapabilities,
  coinsToUsdCents,
  usdCentsToCoins,
  computeCashEconomics,
} = require('./levelConfig.cjs');
const { awardXpSafe } = require('./xpAward');

// ----------------------------------------------------------------------
// FRAUD PROTECTION – daily velocity, new account, interaction pairs
// ----------------------------------------------------------------------
const getTodayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};

const enforceDailyLimit = async (userId, amount, type, limit) => {
  const today = getTodayKey();
  const docRef = admin.firestore().collection('fraud_limits').doc(`${userId}_${today}`);
  await admin.firestore().runTransaction(async (t) => {
    const snap = await t.get(docRef);
    const current = snap.exists ? (snap.data()[`${type}Total`] || 0) : 0;
    if (current + amount > limit) {
      throw new functions.https.HttpsError('resource-exhausted', `Daily ${type} limit exceeded.`);
    }
    t.set(docRef, {
      [`${type}Total`]: admin.firestore.FieldValue.increment(amount),
      expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
    }, { merge: true });
  });
};

const flagSuspiciousActivity = async (userId, amount, reason) => {
  await admin.firestore().collection('fraud_flags').add({
    userId,
    amount,
    reason,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
};

const checkNewAccountAbuse = async (userId, amount) => {
  if (amount < 5000) return;
  try {
    const userSnap = await admin.firestore().collection('users').doc(userId).get();
    if (!userSnap.exists) return;
    const createdAt = userSnap.data().createdAt;
    if (!createdAt) return;
    const accountAgeMs = Date.now() - createdAt.toMillis();
    if (accountAgeMs < SUSPICIOUS_NEW_ACCOUNT_HOURS * 3600000) {
      await flagSuspiciousActivity(userId, amount,
        `High-value operation from account younger than ${SUSPICIOUS_NEW_ACCOUNT_HOURS}h`);
    }
  } catch (e) {
    logger.warn('New account abuse check failed', { error: e.message });
  }
};

const checkMutualTransfer = async (senderUid, receiverUid, amount) => {
  if (senderUid === receiverUid) return;
  const key = [senderUid, receiverUid].sort().join('_');
  const docRef = admin.firestore().collection('fraud_interactions').doc(key);
  const flagInfo = await admin.firestore().runTransaction(async (t) => {
    const snap = await t.get(docRef);
    const data = snap.exists ? snap.data() : { totalAmount: 0, count: 0, lastTs: 0 };
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    if (data.lastTs < oneHourAgo) {
      t.set(docRef, {
        totalAmount: amount,
        count: 1,
        lastTs: Date.now(),
        firstTs: Date.now(),
        expireAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      }, { merge: true });
      return null;
    }
    const newTotal = data.totalAmount + amount;
    const newCount = data.count + 1;
    t.set(docRef, {
      totalAmount: newTotal,
      count: newCount,
      lastTs: Date.now(),
      expireAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    }, { merge: true });
    return (newTotal > 50000 || newCount > 5) ? { newTotal, newCount } : null;
  });
  if (flagInfo) {
    await Promise.all([
      flagSuspiciousActivity(senderUid, amount,
        `Suspicious mutual transfer pair with ${receiverUid}: total ${flagInfo.newTotal}, count ${flagInfo.newCount}`),
      flagSuspiciousActivity(receiverUid, amount,
        `Suspicious mutual transfer pair with ${senderUid}: total ${flagInfo.newTotal}, count ${flagInfo.newCount}`),
    ]);
  }
};

// ----------------------------------------------------------------------
// WALLET LOCKING HELPERS
// ----------------------------------------------------------------------
// Balance reads/writes now resolve `users_private/{uid}` (N324): `coins` and
// `lockedCoins` must never sit on the world-readable `users/{uid}` doc.
const getAvailableBalance = (privateData) => availableFrom(privateData);

// ----------------------------------------------------------------------
// ENVIRONMENT & STRIPE
// ----------------------------------------------------------------------
let stripeClient = null;
function getStripe() {
  if (stripeClient) return stripeClient;
  const secretKey = getRuntimeConfig('STRIPE_SECRET_KEY', 'stripe.secret_key');
  if (!secretKey) return null;
  stripeClient = new Stripe(secretKey, { apiVersion: '2023-10-16' });
  return stripeClient;
}
const DEFAULT_GIFT_TYPES = require('./levelConfig.cjs').GIFT_VALUES;

// ----------------------------------------------------------------------
// 1. addCoins (credit) – double‑entry: credit user, debit system coin supply
// ----------------------------------------------------------------------
// Client-callable addCoins is RESTRICTED to allowlisted engagement reasons
// with per-reason daily caps. Everything else (purchases, ads, gifts, levels)
// is minted through dedicated server-side functions; a generic client coin
// faucet would be an exploit.
// Client-allowlisted reward reasons. Caps are expressed as BOTH a per-call
// ceiling and a daily COIN-VOLUME ceiling — never as a transaction count.
// Capping the number of calls while trusting a client-supplied `amount`
// (bounded only by MAX_COIN_OPERATION) let a caller mint the maximum on every
// call; the daily budget below is enforced on summed coin volume.
// A reason may only appear here if a real client path calls `addCoins` with it
// AND no verified server path already pays for the same action. Seven reasons
// (post_created_bonus, reel_watch, reel_reaction, comment, like, watch_ad,
// feed_view) had no caller at all — they were a ~2,000 coins/day faucet any
// signed-in client could pull with a bare callable. `watch_ad` was the worst:
// `watchAd` already pays for a verified impression, so the duplicate reason was
// pure minting. `clientAddReasonGuard` fails if a new key has no caller.
const CLIENT_ADD_REASON_LIMITS = {
  quiz_correct: { perTx: 20, dailyCoins: 100 },
  profile_complete: { perTx: 100, dailyCoins: 100 },
};

exports.addCoins = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { amount, reason, metadata = {}, idempotencyKey } = data;
    if (!amount || typeof amount !== 'number' || amount <= 0 || amount > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be between 1 and ${MAX_COIN_OPERATION}.`);
    }
    const dailyLimit = CLIENT_ADD_REASON_LIMITS[reason];
    if (!dailyLimit) {
      throw new functions.https.HttpsError(
        'permission-denied',
        `Reason "${reason}" is not allowlisted for client addCoins. Use the dedicated server-side function for this credit.`
      );
    }
    if (amount > dailyLimit.perTx) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        `Amount ${amount} exceeds the per-call ceiling of ${dailyLimit.perTx} for "${reason}".`
      );
    }
    await checkRateLimit(uid, 'addCoins', 10, 60000);

    // Per-reason DAILY COIN-VOLUME CAP. The previous implementation summed
    // `coin_transactions` in a read *outside* the credit transaction: two
    // concurrent calls both read the pre-commit total and both passed, so the
    // cap could be exceeded at will (and the query itself was unbounded).
    // `enforceDailyLimit` is the atomic, single-document limiter the gift and
    // ad paths already use.
    try {
      await enforceDailyLimit(uid, amount, `addcoins_${reason}`, dailyLimit.dailyCoins);
    } catch (err) {
      if (err?.code === 'resource-exhausted') {
        throw new functions.https.HttpsError(
          'resource-exhausted',
          `Daily coin budget reached for "${reason}" (${dailyLimit.dailyCoins} coins/day).`
        );
      }
      if (err instanceof functions.https.HttpsError) throw err;
      throw new functions.https.HttpsError('internal', 'Reward cap check failed: ' + err.message);
    }

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        const existing = ledgerSnap.data();
        if (existing.userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return existing.result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const { coins: oldBalance } = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const newBalance = oldBalance + amount;
      writeCoinBalance(t, uid, { coins: newBalance });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      const txData = {
        userId: uid, type: 'credit', amount, reason, metadata,
        idempotencyKey: key, balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      };
      t.set(txRef, txData);

      createLedgerEntry(t, 'system:coin_supply', `users:${uid}`, amount, { reason, transactionId: txRef.id });

      const resultData = { success: true, newBalance, transactionId: txRef.id };
      t.set(ledgerRef, {
        function: 'addCoins',
        userId: uid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      // Incremental supply (O(1))
      const supplyRef = admin.firestore().collection('system').doc('coin_supply');
      t.set(supplyRef, { totalCoins: admin.firestore.FieldValue.increment(amount) }, { merge: true });

      return resultData;
    });

    logEvent('add_coins_success', { uid, amount, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 2. spendCoins (debit) – respects lockedCoins; ledger: debit user, credit system
// ----------------------------------------------------------------------
exports.spendCoins = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { amount, reason, metadata = {}, idempotencyKey } = data;
    if (!amount || typeof amount !== 'number' || amount <= 0 || amount > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be between 1 and ${MAX_COIN_OPERATION}.`);
    }
    await checkRateLimit(uid, 'spendCoins', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const { coins: dataCoins, lockedCoins: dataLocked } = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: dataCoins, lockedCoins: dataLocked });
      if (available < amount) throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins (some may be locked).');

      const newBalance = dataCoins - amount;
      writeCoinBalance(t, uid, { coins: newBalance });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid, type: 'debit', amount, reason, metadata,
        idempotencyKey: key, balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      createLedgerEntry(t, `users:${uid}`, 'system:coin_supply', amount, { reason, transactionId: txRef.id });

      const resultData = { success: true, newBalance, transactionId: txRef.id };
      t.set(ledgerRef, {
        function: 'spendCoins',
        userId: uid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      t.set(admin.firestore().collection('system').doc('coin_supply'),
        { totalCoins: admin.firestore.FieldValue.increment(-amount) }, { merge: true });

      return resultData;
    });

    logEvent('spend_coins_success', { uid, amount, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 3. transferCoins – double‑entry: debit sender, credit receiver
// ----------------------------------------------------------------------
exports.transferCoins = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { toUserId, amount, reason, metadata = {}, idempotencyKey } = data;
    if (!toUserId || typeof toUserId !== 'string') throw new functions.https.HttpsError('invalid-argument', 'toUserId is required.');
    if (!amount || typeof amount !== 'number' || amount <= 0 || amount > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be between 1 and ${MAX_COIN_OPERATION}.`);
    }
    if (toUserId === senderUid) throw new functions.https.HttpsError('invalid-argument', 'Cannot transfer to yourself.');

    await checkRateLimit(senderUid, 'transferCoins', 5, 60000);
    await enforceDailyLimit(senderUid, amount, 'transferOut', 100000);
    await checkNewAccountAbuse(senderUid, amount);
    await checkMutualTransfer(senderUid, toUserId, amount);

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const senderRef = admin.firestore().collection('users').doc(senderUid);
      const receiverRef = admin.firestore().collection('users').doc(toUserId);
      const [senderSnap, receiverSnap] = await Promise.all([t.get(senderRef), t.get(receiverRef)]);
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');
      if (!receiverSnap.exists) throw new functions.https.HttpsError('not-found', 'Receiver not found.');

      // Space tips also bump the space's running tip total. The client cannot
      // write `spaces/{id}` (only the host may update it, and a self-tip is
      // rejected), so the previous client-side `increment` was always denied
      // and the "Tips" total stayed at 0. Bump it here, in the same settled
      // transaction, so the aggregate tracks a real transfer.
      let spaceRef = null;
      if (reason === 'space_tip' && typeof metadata.spaceId === 'string' && metadata.spaceId) {
        spaceRef = admin.firestore().collection('spaces').doc(metadata.spaceId);
        const spaceSnap = await t.get(spaceRef);
        if (!spaceSnap.exists) spaceRef = null;
      }

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < amount) throw new functions.https.HttpsError('failed-precondition', 'Insufficient available balance.');

      const receiverBal = await readCoinBalance(t, toUserId, { fallbackToPublic: true });
      const isGift = reason === 'gift';
      const { fee: platformFee, net: receiverCredit } = isGift
        ? splitGiftValue(amount)
        : { fee: 0, net: amount };
      const senderNewBalance = senderBal.coins - amount;
      const receiverNewBalance = receiverBal.coins + receiverCredit;

      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      writeCoinBalance(t, toUserId, { coins: receiverNewBalance });

      const senderTxRef = admin.firestore().collection('coin_transactions').doc();
      const receiverTxRef = admin.firestore().collection('coin_transactions').doc();
      const baseTx = {
        reason, metadata, idempotencyKey: key,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      };
      t.set(senderTxRef, { userId: senderUid, type: 'debit', amount, balanceAfter: senderNewBalance, relatedUserId: toUserId, ...baseTx });
      t.set(receiverTxRef, { userId: toUserId, type: 'credit', amount: receiverCredit, balanceAfter: receiverNewBalance, relatedUserId: senderUid, ...baseTx });

      createLedgerEntry(t, `users:${senderUid}`, `users:${toUserId}`, receiverCredit, { reason, transactionId: senderTxRef.id });
      if (platformFee > 0) {
        createLedgerEntry(t, `users:${senderUid}`, 'platform:gift_commission', platformFee, {
          reason: 'gift_commission', transactionId: senderTxRef.id,
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`gift_${senderTxRef.id}`), {
          type: 'gift_commission',
          senderId: senderUid,
          creatorId: toUserId,
          grossCoins: amount,
          feeCoins: platformFee,
          creatorNetCoins: receiverCredit,
          currency: 'coins',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
      if (isGift) {
        const giftTxRef = admin.firestore().collection('gift_transactions').doc();
        t.set(giftTxRef, {
          senderId: senderUid,
          receiverId: toUserId,
          postId: null,
          giftType: metadata?.giftType || 'gift',
          value: amount,
          creatorNetCoins: receiverCredit,
          platformFeeCoins: platformFee,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          idempotencyKey: key,
        });
        t.set(admin.firestore().collection('creator_earnings_ledger').doc(), {
          creatorId: toUserId,
          sourceType: 'gift',
          sourceId: giftTxRef.id,
          grossCoins: amount,
          platformFeeCoins: platformFee,
          netCoins: receiverCredit,
          currency: 'coins',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        t.set(admin.firestore().collection('users').doc(toUserId), {
          totalEarned: admin.firestore.FieldValue.increment(receiverCredit),
          lifetimeCoinsEarned: admin.firestore.FieldValue.increment(receiverCredit),
        }, { merge: true });
      }

      if (spaceRef) {
        t.update(spaceRef, { tipsTotalCoins: admin.firestore.FieldValue.increment(amount) });
      }

      const resultData = { success: true, senderNewBalance, receiverNewBalance, transactionId: senderTxRef.id };
      t.set(ledgerRef, {
        function: 'transferCoins',
        userId: senderUid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    const isFreshCommit = Boolean(result?._freshCommit);
    if (isFreshCommit) {
      delete result._freshCommit;
      const transferNotice = {
        type: 'coin_transfer',
        senderId: senderUid,
        title: 'Coins received',
        message: `You received ${amount} coins from another citizen.`,
        actionUrl: '/wallet',
        metadata: { amount, actionUrl: '/wallet' },
      };
      // The in-app inbox record is the durable notice; the push is best-effort.
      writeNotification(toUserId, transferNotice)
        .catch((e) => logger.warn('Coin transfer inbox notification failed', { error: e.message }));
      enqueuePush(toUserId, {
        title: transferNotice.title,
        body: transferNotice.message,
        type: transferNotice.type,
        senderId: senderUid,
        actionUrl: transferNotice.actionUrl,
        data: { from: senderUid, amount, actionUrl: transferNotice.actionUrl },
      }).catch((e) => logger.warn('Coin transfer notification failed', { error: e.message }));
    }

    logEvent('transfer_coins_success', { sender: senderUid, receiver: toUserId, amount });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 4. sendGift – subcollection for gift details, self‑gift & mutual‑pair detection
// ----------------------------------------------------------------------
/**
 * Enforce the recipient's global gift policy (`settings.privacy.whoCanSendGifts`)
 * for every coin-gift path: posts, chat and live. Only `none` was enforced (and
 * only in chat), so a "No one" recipient still received post/live gifts and a
 * "Friends" recipient accepted gifts from strangers.
 */
async function assertGiftPolicyAllowed(recipientUid, senderUid, { recipientData = null, transaction = null } = {}) {
  if (!recipientUid || !senderUid || recipientUid === senderUid) return;
  const db = admin.firestore();
  const data = recipientData
    ?? (transaction
      ? (await transaction.get(db.collection('users').doc(recipientUid))).data()
      : (await db.collection('users').doc(recipientUid).get()).data());
  const scope = data?.settings?.privacy?.whoCanSendGifts || 'everyone';
  if (scope === 'none') {
    throw new functions.https.HttpsError('permission-denied', 'Recipient has disabled incoming gifts.');
  }
  if (scope === 'friends') {
    const refs = [
      db.doc(`follows/${senderUid}_${recipientUid}`),
      db.doc(`follows/${recipientUid}_${senderUid}`),
    ];
    const snaps = transaction ? await transaction.getAll(...refs) : await db.getAll(...refs);
    if (!snaps.every((snap) => snap.exists)) {
      throw new functions.https.HttpsError('permission-denied', 'Only friends can send gifts to this recipient.');
    }
  }
}

exports.sendGift = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { postId, giftType, idempotencyKey } = data;
    if (!postId || !giftType) throw new functions.https.HttpsError('invalid-argument', 'postId and giftType required.');

    const rawGiftConfig = getRuntimeConfig('APP_GIFT_TYPES', 'app.gift_types');
    const parsedGiftTypes = typeof rawGiftConfig === 'string' ? (() => { try { return JSON.parse(rawGiftConfig); } catch { return {}; } })() : (rawGiftConfig || {});
    const giftConfig = { ...DEFAULT_GIFT_TYPES, ...parsedGiftTypes };
    const giftValue = giftConfig[giftType];
    if (!giftValue) throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    const { fee: giftPlatformFee, net: giftNet } = splitGiftValue(giftValue);

    await checkRateLimit(senderUid, 'sendGift', 10, 60000);
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // Pre-read post author for fraud checks outside the atomic coin transaction.
    const postPreSnap = await admin.firestore().collection('posts').doc(postId).get();
    if (postPreSnap.exists) {
      const preAuthorUid = postPreSnap.data().authorId || postPreSnap.data().userId;
      if (preAuthorUid && senderUid === preAuthorUid) {
        // The debit has no counterpart credit (the transaction only credits when
        // author !== sender), so a self-gift destroys coins while still writing
        // gift_transactions and inflating `stats.gifts`/`stats.giftValue`.
        // sendMessageGift and sendLiveGift both reject this; sendGift must too.
        if (GIFT_SELF_SEND_FLAG) {
          await flagSuspiciousActivity(senderUid, giftValue, 'Self-gifting attempt on own post');
        }
        throw new functions.https.HttpsError('invalid-argument', 'You cannot send a gift to yourself.');
      }
      if (preAuthorUid) {
        await checkMutualTransfer(senderUid, preAuthorUid, giftValue);
      }
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const senderRef = admin.firestore().collection('users').doc(senderUid);
      const senderSnap = await t.get(senderRef);
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < giftValue) throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');

      const postRef = admin.firestore().collection('posts').doc(postId);
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post not found.');
      // Posts denormalise the author as `authorId` (firestoreService postDoc and
      // the communities writer). Reading `userId` returned undefined, so every
      // gift failed with 'Post has no author'.
      const postData = postSnap.data();
      const authorUid = postData.authorId || postData.userId;
      if (!authorUid) throw new functions.https.HttpsError('internal', 'Post has no author.');
      await assertGiftPolicyAllowed(authorUid, senderUid, { transaction: t });

      const authorBal = (authorUid !== senderUid) ? await readCoinBalance(t, authorUid, { fallbackToPublic: true }) : senderBal;

      const senderNewBalance = senderBal.coins - giftValue;
      const authorNewBalance = authorBal.coins + giftNet;

      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      if (authorUid !== senderUid) writeCoinBalance(t, authorUid, { coins: authorNewBalance });

      t.update(postRef, {
        'stats.gifts': admin.firestore.FieldValue.increment(1),
        'stats.giftValue': admin.firestore.FieldValue.increment(giftValue),
      });

      const giftDetailRef = postRef.collection('gift_details').doc();
      t.set(giftDetailRef, {
        senderId: senderUid,
        giftType,
        value: giftValue,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const giftTxRef = admin.firestore().collection('gift_transactions').doc();
      const nowGiftTS = admin.firestore.FieldValue.serverTimestamp();
      const giftExpireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      t.set(giftTxRef, {
        senderId: senderUid, receiverId: authorUid, postId, giftType, value: giftValue,
        createdAt: nowGiftTS,
        idempotencyKey: key,
        expireAt: giftExpireAt,
      });

      const senderTxRef = admin.firestore().collection('coin_transactions').doc();
      t.set(senderTxRef, {
        userId: senderUid,
        type: 'debit',
        amount: giftValue,
        reason: 'gift',
        relatedUserId: authorUid,
        metadata: { postId, giftType },
        idempotencyKey: key,
        balanceAfter: senderNewBalance,
        createdAt: nowGiftTS,
        expireAt: giftExpireAt,
      });

      if (authorUid !== senderUid) {
        const authorTxRef = admin.firestore().collection('coin_transactions').doc();
        t.set(authorTxRef, {
          userId: authorUid,
          type: 'credit',
          amount: giftNet,
          reason: 'gift_received',
          relatedUserId: senderUid,
          metadata: { postId, giftType },
          idempotencyKey: `${key}_rx`,
          balanceAfter: authorNewBalance,
          createdAt: nowGiftTS,
          expireAt: giftExpireAt,
        });

        // `creator_earnings_ledger` is the creator-facing earnings record read
        // by getCreatorEarningsLedger and the post analytics split. Gross, the
        // platform fee and net are stored together so the payout and revenue
        // reports reconcile from the same record.
        t.set(admin.firestore().collection('creator_earnings_ledger').doc(), {
          creatorId: authorUid,
          sourceType: 'gift',
          sourceId: giftTxRef.id,
          postId,
          grossCoins: giftValue,
          platformFeeCoins: giftPlatformFee,
          netCoins: giftNet,
          currency: 'coins',
          createdAt: nowGiftTS,
          expireAt: giftExpireAt,
        });

        // Lifetime earnings become real the moment a real credit exists.
        // `totalEarned` is intentionally not seeded at signup (an unknown is
        // not zero), so the first gift is what establishes it.
        t.set(admin.firestore().collection('users').doc(authorUid), {
          totalEarned: admin.firestore.FieldValue.increment(giftNet),
          lifetimeCoinsEarned: admin.firestore.FieldValue.increment(giftNet),
          updatedAt: nowGiftTS,
        }, { merge: true });
      }

      createLedgerEntry(t, `users:${senderUid}`, `users:${authorUid}`, giftNet, { reason: 'gift', postId, giftType, transactionId: giftTxRef.id });
      if (giftPlatformFee > 0) {
        createLedgerEntry(t, `users:${senderUid}`, 'platform:gift_commission', giftPlatformFee, {
          reason: 'gift_commission', postId, giftType, transactionId: giftTxRef.id,
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`gift_${giftTxRef.id}`), {
          type: 'gift_commission',
          senderId: senderUid,
          creatorId: authorUid,
          postId,
          grossCoins: giftValue,
          feeCoins: giftPlatformFee,
          creatorNetCoins: giftNet,
          currency: 'coins',
          createdAt: nowGiftTS,
        });
      }

      const resultData = { success: true, newBalance: senderNewBalance, giftTxId: giftTxRef.id, receiverId: authorUid };
      t.set(ledgerRef, {
        function: 'sendGift',
        userId: senderUid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    const isFreshGiftCommit = Boolean(result?._freshCommit);
    if (isFreshGiftCommit) {
      delete result._freshCommit;
      if (result.receiverId && result.receiverId !== senderUid) {
        enqueuePush(result.receiverId, {
          title: 'New gift received!',
          body: `You received a ${giftType} gift worth ${giftValue} coins`,
          type: 'gift_received',
          data: { from: senderUid, postId, giftType },
        }).catch((e) => logger.warn('Coin transfer notification failed', { error: e.message }));
      }
    }

    logEvent('gift_sent', { sender: senderUid, postId, giftType, value: giftValue });

    // In-app notification for the receiver — written server-side (the gift is
    // proved here, and `gift_received` is a trusted type a client may not mint).
    // Guarded by the fresh-commit flag like the push above: a replay re-reads
    // the ledger result, and without this it wrote a SECOND gift_received row
    // (fresh uuid) and bumped the unread shard twice for one gift.
    if (isFreshGiftCommit && result && result.receiverId && result.receiverId !== senderUid) {
      const receiverSnap = await admin.firestore().collection('users').doc(senderUid).get();
      const senderName = receiverSnap.exists ? (receiverSnap.data().displayName || senderUid) : `user ${String(senderUid).slice(0, 6)}`;
      await writeNotification(result.receiverId, {
        type: 'gift_received',
        title: 'Gift received! 🎁',
        message: `You received a ${giftType} gift worth ${giftValue} coins`,
        senderId: senderUid,
        senderName,
        actionUrl: `/post/${postId}`,
        metadata: { postId, giftType, cost: giftValue },
      }).catch((err) => logger.warn('Gift notification failed', { error: err.message }));
    }

    // Gift XP: the sender's own action, plus the recipient's `gift_received`.
    // Both are awarded here (the gift transaction id is the idempotency key) so
    // a client cannot mint recipient XP without a real gift — the bare
    // awardExperience callable cannot prove a gift happened.
    await awardXpSafe(senderUid, 'gift_sent', { source: result.giftTxId });
    if (result && result.receiverId && result.receiverId !== senderUid) {
      await awardXpSafe(result.receiverId, 'gift_received', { source: result.giftTxId });
    }
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 4b. sendMessageGift — real-time chat gift with atomic ledger & bubble
// ----------------------------------------------------------------------
exports.sendMessageGift = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { conversationId, recipientId, giftType, idempotencyKey, note = '' } = data || {};
    if (!conversationId || !recipientId || !giftType) {
      throw new functions.https.HttpsError('invalid-argument', 'conversationId, recipientId, and giftType are required.');
    }
    if (senderUid === recipientId) {
      throw new functions.https.HttpsError('invalid-argument', 'You cannot send a chat gift to yourself.');
    }

    const rawGiftConfig = getRuntimeConfig('APP_GIFT_TYPES', 'app.gift_types');
    const parsedGiftTypes = typeof rawGiftConfig === 'string'
      ? (() => { try { return JSON.parse(rawGiftConfig); } catch { return {}; } })()
      : (rawGiftConfig || {});
    const giftConfig = { ...DEFAULT_GIFT_TYPES, ...parsedGiftTypes };
    const giftValue = giftConfig[giftType];
    if (!giftValue) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }
    const { fee: giftPlatformFee, net: giftNet } = splitGiftValue(giftValue);

    await checkRateLimit(senderUid, 'sendMessageGift', 10, 60000);
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    const [block1, block2] = await Promise.all([
      admin.firestore().collection('blocks').doc(`${senderUid}_${recipientId}`).get(),
      admin.firestore().collection('blocks').doc(`${recipientId}_${senderUid}`).get(),
    ]);
    if (block1.exists || block2.exists) {
      throw new functions.https.HttpsError('permission-denied', 'Gifting is unavailable between blocked accounts.');
    }

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    await checkMutualTransfer(senderUid, recipientId, giftValue);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const convRef = admin.firestore().collection('conversations').doc(conversationId);
      const convSnap = await t.get(convRef);
      if (!convSnap.exists) throw new functions.https.HttpsError('not-found', 'Conversation not found.');
      const conv = convSnap.data();
      const participants = Array.isArray(conv.participants) ? conv.participants : [];
      if (!participants.includes(senderUid) || !participants.includes(recipientId)) {
        throw new functions.https.HttpsError('permission-denied', 'Both sender and recipient must be participants in this conversation.');
      }

      const senderSnap = await t.get(admin.firestore().collection('users').doc(senderUid));
      const recipientSnap = await t.get(admin.firestore().collection('users').doc(recipientId));
      if (!senderSnap.exists || !recipientSnap.exists) {
        throw new functions.https.HttpsError('not-found', 'User account not found.');
      }
      await assertGiftPolicyAllowed(recipientId, senderUid, {
        recipientData: recipientSnap.data(),
        transaction: t,
      });

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < giftValue) {
        throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');
      }
      const recipientBal = await readCoinBalance(t, recipientId, { fallbackToPublic: true });

      const senderNewBalance = senderBal.coins - giftValue;
      const recipientNewBalance = recipientBal.coins + giftNet;
      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      writeCoinBalance(t, recipientId, { coins: recipientNewBalance });

      const senderName = senderSnap.data()?.displayName || senderSnap.data()?.username || 'Citizen';
      const recipientName = recipientSnap.data()?.displayName || recipientSnap.data()?.username || 'Citizen';
      const cleanedNote = typeof note === 'string' ? note.trim().slice(0, 140) : '';

      const giftTxRef = admin.firestore().collection('gift_transactions').doc();
      const senderTxRef = admin.firestore().collection('coin_transactions').doc();
      const recipientTxRef = admin.firestore().collection('coin_transactions').doc();
      const nowTS = admin.firestore.FieldValue.serverTimestamp();
      const expireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

      t.set(giftTxRef, {
        senderId: senderUid,
        receiverId: recipientId,
        conversationId,
        giftType,
        value: giftValue,
        note: cleanedNote,
        createdAt: nowTS,
        idempotencyKey: key,
        expireAt,
      });

      t.set(senderTxRef, {
        userId: senderUid,
        type: 'debit',
        amount: giftValue,
        balanceAfter: senderNewBalance,
        relatedUserId: recipientId,
        reason: 'chat_gift_sent',
        metadata: { conversationId, giftType, giftTxId: giftTxRef.id },
        idempotencyKey: key,
        createdAt: nowTS,
        expireAt,
      });
      t.set(recipientTxRef, {
        userId: recipientId,
        type: 'credit',
        amount: giftNet,
        balanceAfter: recipientNewBalance,
        relatedUserId: senderUid,
        reason: 'chat_gift_received',
        metadata: { conversationId, giftType, giftTxId: giftTxRef.id },
        idempotencyKey: key,
        createdAt: nowTS,
        expireAt,
      });

      createLedgerEntry(t, `users:${senderUid}`, `users:${recipientId}`, giftNet, {
        reason: 'chat_gift',
        conversationId,
        giftType,
        transactionId: giftTxRef.id,
      });
      if (giftPlatformFee > 0) {
        createLedgerEntry(t, `users:${senderUid}`, 'platform:gift_commission', giftPlatformFee, {
          reason: 'gift_commission', conversationId, giftType, transactionId: giftTxRef.id,
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`gift_${giftTxRef.id}`), {
          type: 'gift_commission', senderId: senderUid, creatorId: recipientId,
          conversationId, grossCoins: giftValue, feeCoins: giftPlatformFee,
          creatorNetCoins: giftNet, currency: 'coins', createdAt: nowTS,
        });
      }
      t.set(admin.firestore().collection('creator_earnings_ledger').doc(), {
        creatorId: recipientId, sourceType: 'gift', sourceId: giftTxRef.id,
        conversationId, grossCoins: giftValue, platformFeeCoins: giftPlatformFee,
        netCoins: giftNet, currency: 'coins', createdAt: nowTS, expireAt,
      });
      t.set(admin.firestore().collection('users').doc(recipientId), {
        totalEarned: admin.firestore.FieldValue.increment(giftNet),
        lifetimeCoinsEarned: admin.firestore.FieldValue.increment(giftNet),
      }, { merge: true });

      const msgRef = convRef.collection('messages').doc();
      const messageText = `Sent a ${giftType} gift (${giftValue} coins) to ${recipientName}`;
      t.set(msgRef, {
        id: msgRef.id,
        conversationId,
        senderId: senderUid,
        senderName,
        senderPhoto: senderSnap.data()?.photoURL || null,
        type: 'gift_message',
        content: cleanedNote || messageText,
        giftData: {
          giftTxId: giftTxRef.id,
          giftType,
          coins: giftValue,
          recipientId,
          recipientName,
          note: cleanedNote,
        },
        giftTransactionId: giftTxRef.id,
        reactions: {},
        isEdited: false,
        isDeleted: false,
        deletedFor: [],
        readBy: [senderUid],
        deliveredTo: [senderUid],
        createdAt: nowTS,
        updatedAt: nowTS,
      });

      t.set(admin.firestore().collection('last_messages').doc(conversationId), {
        messageId: msgRef.id,
        senderId: senderUid,
        type: 'gift_message',
        text: messageText.slice(0, 120),
        timestamp: nowTS,
        updatedAt: nowTS,
      });
      t.update(convRef, {
        lastActivity: nowTS,
        updatedAt: nowTS,
      });

      const resultData = {
        success: true,
        newBalance: senderNewBalance,
        receiverNewBalance: recipientNewBalance,
        giftTxId: giftTxRef.id,
        messageId: msgRef.id,
        receiverId: recipientId,
        senderName,
      };

      t.set(ledgerRef, {
        function: 'sendMessageGift',
        userId: senderUid,
        result: resultData,
        processedAt: nowTS,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    if (result?._freshCommit) {
      delete result._freshCommit;
      const settingsSnap = await admin.firestore().collection('user_settings').doc(recipientId).get();
      const prefs = settingsSnap.exists ? settingsSnap.data()?.notificationPreferences : null;
      if (prefs?.giftNotifications !== false) {
        const safeSenderName = result.senderName || `user ${String(senderUid).slice(0, 6)}`;
        await writeNotification(recipientId, {
          type: 'gift_received',
          title: 'Chat gift received',
          message: `${safeSenderName} sent you a ${giftType} gift (${giftValue} coins)`,
          senderId: senderUid,
          senderName: safeSenderName,
          actionUrl: conversationId ? `/messages/${conversationId}` : null,
          metadata: { conversationId, giftType, coins: giftValue, giftTxId: result.giftTxId },
        }).catch((err) => logger.warn('Chat gift notification failed', { error: err.message }));

        if (prefs?.push !== false) {
          await enqueuePush(recipientId, {
            title: 'Chat gift received',
            body: `${safeSenderName} sent you a ${giftType} gift (${giftValue} coins)`,
            type: 'gift_received',
            conversationId,
            clickAction: `/messages/${conversationId}`,
          }).catch((e) => logger.warn('Chat gift push failed', { error: e.message }));
        }
      }

      await awardXpSafe(senderUid, 'gift_sent', { source: result.giftTxId });
      await awardXpSafe(recipientId, 'gift_received', { source: result.giftTxId });
    }

    logEvent('chat_gift_sent', { sender: senderUid, recipient: recipientId, conversationId, giftType, value: giftValue });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 5. boostPost – ownership enforced, cost cap
// ----------------------------------------------------------------------
exports.boostPost = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { postId, days, idempotencyKey } = data;
    if (!postId || !days || typeof days !== 'number' || days <= 0 || days > 30) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and days (1‑30) required.');
    }

    const boostDailyRate = BOOST_DAILY_RATE;
    const totalCost = boostDailyRate * days;
    if (totalCost > MAX_COIN_OPERATION) throw new functions.https.HttpsError('invalid-argument', `Boost cost exceeds maximum allowed.`);

    await checkRateLimit(uid, 'boostPost', 3, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const boostBal = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: boostBal.coins, lockedCoins: boostBal.lockedCoins });
      if (available < totalCost) throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');

      const postRef = admin.firestore().collection('posts').doc(postId);
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post does not exist.');
      // Posts store the author as `authorId`; `userId` is undefined, so this
      // ownership check rejected the real owner ("Only the post owner can
      // boost") and boosting could never succeed.
      const boostPostData = postSnap.data();
      const postAuthorId = boostPostData.authorId || boostPostData.userId;
      if (postAuthorId !== uid) throw new functions.https.HttpsError('permission-denied', 'Only the post owner can boost.');
      // Only an *active* boost blocks a new one; an expired promotion must be
      // re-purchasable (the old check blocked the post forever).
      const priorExpiresAt = boostPostData.boostData?.boostExpiresAt;
      const boostStillActive = boostPostData.boostData?.isBoosted === true &&
        (typeof priorExpiresAt !== 'number' || priorExpiresAt > Date.now());
      if (boostStillActive) throw new functions.https.HttpsError('failed-precondition', 'Post is already boosted.');

      const newBalance = boostBal.coins - totalCost;
      writeCoinBalance(t, uid, { coins: newBalance });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid, type: 'debit', amount: totalCost, reason: 'post_boost',
        metadata: { postId, days }, idempotencyKey: key, balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      createLedgerEntry(t, `users:${uid}`, 'system:coin_supply', totalCost, { reason: 'post_boost', postId, transactionId: txRef.id });

      // The burn must also leave the supply counter, or `auditCoins` reports
      // drift after every boost and buries real drift in false positives.
      t.set(admin.firestore().collection('system').doc('coin_supply'),
        { totalCoins: admin.firestore.FieldValue.increment(-totalCost) }, { merge: true });

      const boostGrossUsdCents = coinsToUsdCents(totalCost);
      const boostServingCostCents = boostGrossUsdCents > 0 ? Math.max(1, Math.ceil(boostGrossUsdCents * 0.1)) : 0;
      t.set(admin.firestore().collection('platform_revenue').doc(`boost_${txRef.id}`), {
        type: 'post_boost',
        accountingCategory: 'coin_sink_revenue',
        userId: uid,
        postId,
        days,
        grossCoins: totalCost,
        grossUsdCents: boostGrossUsdCents,
        servingCostCents: boostServingCostCents,
        netProfitCents: boostGrossUsdCents - boostServingCostCents,
        currency: 'coins',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const boostExpiresAt = Date.now() + days * 86400000;
      t.update(postRef, {
        'boostData.isBoosted': true,
        'boostData.boostedBy': uid,
        'boostData.boostExpiresAt': boostExpiresAt,
      });

      const boostedRef = admin.firestore().collection('boosted_posts').doc(postId);
      t.set(boostedRef, {
        postId, userId: postAuthorId, boostedBy: uid,
        expiresAt: boostExpiresAt,
        // TTL: drop the ranking signal once the promotion lapses so an expired
        // boost cannot keep surfacing the post (and the feed read stays small).
        expireAt: new Date(boostExpiresAt),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const resultData = { success: true, newBalance, boostedExpiresAt: boostExpiresAt };
      t.set(ledgerRef, {
        function: 'boostPost',
        userId: uid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return resultData;
    });

    logEvent('post_boosted', { uid, postId, days, cost: totalCost });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 6. requestWithdrawal – with wallet locking, cooldown, daily cap, review
// ----------------------------------------------------------------------
exports.requestWithdrawal = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { amount, paymentMethod, paymentDetails, idempotencyKey } = data;
    // Coins are an integer unit; a fractional amount would flow into
    // lockedCoins, the ledger and the USD payout. Reject it at the boundary.
    if (!amount || typeof amount !== 'number' || !Number.isInteger(amount) || amount <= 0 || amount > MAX_COIN_OPERATION * 5) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be a whole number between 1 and ${MAX_COIN_OPERATION * 5}.`);
    }
    if (amount < MIN_WITHDRAWAL_COINS) {
      throw new functions.https.HttpsError('invalid-argument', `Minimum withdrawal is ${MIN_WITHDRAWAL_COINS} coins.`);
    }
    if (!paymentMethod || !paymentDetails) throw new functions.https.HttpsError('invalid-argument', 'paymentMethod and paymentDetails required.');
    // Reject an unpayable method at request time, before any coins are locked.
    // PayPal has no settlement integration and any other non-Stripe method
    // cannot be paid out; queueing such a request would lock the creator's
    // coins behind a payout that can never be sent.
    if (!STRIPE_PAYOUT_METHODS.has(paymentMethod)) {
      throw new functions.https.HttpsError(
        'invalid-argument',
        `Unsupported payout method "${paymentMethod}". Withdrawals settle to a connected Stripe payout account.`
      );
    }

    const configuredMinLevel = Number(getRuntimeConfig('WITHDRAWAL_MIN_LEVEL', 'app.withdrawal_min_level')) || LEVEL_GATES.withdrawals;
    const userRef = admin.firestore().collection('users').doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
    const userData = userSnap.data();
    // The withdrawal gate is the canonical capability helper, not a bare level
    // comparison, so a verified or partner/elite creator is admitted exactly as
    // the client advertises. An operator may still raise the level floor via
    // config, which can only tighten the gate.
    const capabilities = getCreatorCapabilities(userData);
    if (!capabilities.canWithdraw) {
      throw new functions.https.HttpsError('failed-precondition', `Withdrawals unlock at Level ${LEVEL_GATES.withdrawals}.`);
    }
    if (configuredMinLevel > LEVEL_GATES.withdrawals && (userData.level || 0) < configuredMinLevel) {
      throw new functions.https.HttpsError('failed-precondition', `Minimum level ${configuredMinLevel} required.`);
    }

    const privateSnap = await admin.firestore().collection('users_private').doc(uid).get();
    const privateData = privateSnap.exists ? privateSnap.data() : {};
    // Legacy fallback (pre-migration accounts) so a balance is not under-read.
    const available = availableFrom(
      privateData.coins === undefined ? { ...privateData, coins: userData.coins, lockedCoins: privateData.lockedCoins ?? userData.lockedCoins } : privateData
    );
    if (available < amount) throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins (some may be locked).');

    // Completion stamps the PRIVATE balance doc (withdrawalSettlement writes
    // through coinBalance). Reading the public profile always saw `undefined`,
    // so the cooldown never fired.
    const lastCompletedTs = privateData.lastWithdrawalCompletedAt ?? userData.lastWithdrawalCompletedAt;
    const lastWithdrawalCompletedAt =
      typeof lastCompletedTs?.toMillis === 'function'
        ? lastCompletedTs.toMillis()
        : (Number(lastCompletedTs) || 0);
    if (Date.now() - lastWithdrawalCompletedAt < WITHDRAWAL_COOLDOWN_MS) {
      throw new functions.https.HttpsError('failed-precondition', 'Please wait before requesting another withdrawal.');
    }

    const today = getTodayKey();
    const dailyDocRef = admin.firestore().collection('fraud_limits').doc(`wd_${uid}_${today}`);
    try {
      await admin.firestore().runTransaction(async (t) => {
        const snap = await t.get(dailyDocRef);
        const count = snap.exists ? (snap.data().count || 0) : 0;
        if (count >= MAX_DAILY_WITHDRAWAL_REQUESTS) throw new Error('DAILY_LIMIT');
        t.set(dailyDocRef, { count: admin.firestore.FieldValue.increment(1), expireAt: new Date(Date.now() + 48 * 60 * 60 * 1000) }, { merge: true });
      });
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      if (err?.message === 'DAILY_LIMIT') {
        throw new functions.https.HttpsError('resource-exhausted', 'Daily withdrawal request limit reached.');
      }
      throw new functions.https.HttpsError('internal', 'Could not verify daily withdrawal limit.');
    }

    // The request cap is exactly 5 * MAX_COIN_OPERATION, which equals the
    // default review threshold; a strict `>` made review unreachable.
    const requiresReview = amount >= MANUAL_REVIEW_THRESHOLD;
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const withdrawalRef = admin.firestore().collection('withdrawal_requests').doc();

    // Lock the coins, write the request, the lock transaction and the
    // idempotency record in ONE transaction. Previously the ledger was read
    // before the lock and written after it, so a retried request re-locked the
    // same coins (double lock, and a second withdrawal row for one intent).
    const resultData = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const freshBal = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const freshAvailable = getAvailableBalance({ coins: freshBal.coins, lockedCoins: freshBal.lockedCoins });
      if (freshAvailable < amount) throw new functions.https.HttpsError('failed-precondition', 'Insufficient coins at lock time.');

      const lockPatch = { lockedCoins: admin.firestore.FieldValue.increment(amount) };
      if (freshBal.data?.coins === undefined) {
        lockPatch.coins = freshBal.coins;
        lockPatch.lockedCoins = freshBal.lockedCoins + amount;
      }
      writeCoinBalance(t, uid, lockPatch);
      t.set(withdrawalRef, {
        userId: uid, amount, paymentMethod, paymentDetails,
        status: requiresReview ? 'pending_review' : 'pending',
        idempotencyKey: key,
        createdAt: serverTS(),
      });

      const lockTxRef = admin.firestore().collection('coin_transactions').doc();
      t.set(lockTxRef, {
        userId: uid, type: 'withdrawal_lock', amount, reason: 'withdrawal_request',
        metadata: { withdrawalId: withdrawalRef.id },
        idempotencyKey: key,
        balanceAfter: freshBal.coins,
        createdAt: serverTS(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      const res = { success: true, withdrawalId: withdrawalRef.id, requiresReview };
      t.set(ledgerRef, {
        function: 'requestWithdrawal',
        userId: uid,
        result: res,
        processedAt: serverTS(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return res;
    });

    await admin.firestore().collection('admin_notifications').add({
      type: 'new_withdrawal', userId: uid, amount,
      withdrawalId: withdrawalRef.id, requiresReview,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    logEvent('withdrawal_requested', { uid, amount, withdrawalId: withdrawalRef.id });
    return resultData;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 7. processWithdrawal (admin HTTPS) – distributed lock, coin‑to‑fiat conversion
// ----------------------------------------------------------------------
exports.processWithdrawal = functions.https.onRequest(async (req, res) => {
  const authHeader = req.headers.authorization;
  const expectedSecret = getRuntimeConfig('ADMIN_WITHDRAWAL_SECRET', 'admin.withdrawal_secret'); // fail-closed: must be configured
  if (!expectedSecret || !authHeader || authHeader !== `Bearer ${expectedSecret}`) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { withdrawalId, action } = req.body || {};
  try {
    const result = await settleWithdrawal(
      { stripe: getStripe(), createLedgerEntry },
      withdrawalId,
      action
    );
    if (result.status === 'completed') {
      logEvent('withdrawal_approved', {
        withdrawalId, amount: result.amount, usdAmount: result.usdAmount,
      });
      res.json({ success: true, ...result });
    } else {
      logEvent('withdrawal_rejected', { withdrawalId });
      res.json({ success: true, ...result });
    }
  } catch (err) {
    if (err instanceof functions.https.HttpsError) {
      const code = err.code === 'not-found' ? 404
        : err.code === 'invalid-argument' ? 400
        : err.code === 'failed-precondition' || err.code === 'aborted' ? 409
        : err.code === 'unavailable' ? 502
        : 500;
      res.status(code).json({ error: err.message });
      return;
    }
    logger.error('processWithdrawal failed', { error: err.message });
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// ----------------------------------------------------------------------
// 8. recordAdImpression (sharded counter)
// ----------------------------------------------------------------------
exports.recordAdImpression = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { adId, placement } = data;
    if (!adId || !placement) throw new functions.https.HttpsError('invalid-argument', 'adId and placement required.');

    await admin.firestore().collection('ad_impressions').add({
      adId, userId: uid, placement,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    });

    const adStatsRef = admin.firestore().collection('ad_stats').doc(adId);
    const shardId = Math.floor(Math.random() * 10);
    await adStatsRef.collection('shards').doc(String(shardId)).set(
      { impressions: admin.firestore.FieldValue.increment(1) }, { merge: true }
    );

    logEvent('ad_impression', { adId, userId: uid, placement });
    return { success: true };
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 8b. reportAd — a user flags a creative as misleading/offensive
//
//  Ads are server-written, so an ad report is stored server-side too. The
//  document shape matches the other report queues (status/reporterId/reason)
//  so the admin moderation queue can read it with no special casing.
// ----------------------------------------------------------------------
exports.reportAd = functions.https.onCall(async (data, context) => {
  const uid = getUserIdFromContext(context);
  const { adId, reason = '', details = '' } = data || {};
  if (!adId) throw new functions.https.HttpsError('invalid-argument', 'adId is required.');

  const cleanedReason = String(reason).replace(/<[^>]*>/g, '').trim().slice(0, 300) || 'unspecified';
  await checkRateLimit(uid, 'reportAd', 10, 60000);

  const reportRef = admin.firestore().collection('ad_reports').doc(`${uid}_${adId}`);
  if ((await reportRef.get()).exists) {
    throw new functions.https.HttpsError('already-exists', 'You have already reported this ad.');
  }

  const reporterSnap = await admin.firestore().doc(`users/${uid}`).get().catch(() => null);
  const reporter = reporterSnap && reporterSnap.exists ? reporterSnap.data() : {};
  const adSnap = await admin.firestore().doc(`ads/${adId}`).get().catch(() => null);
  const ad = adSnap && adSnap.exists ? adSnap.data() : {};

  await reportRef.set({
    adId,
    reporterId: uid,
    reporterName: reporter.username || reporter.displayName || null,
    reason: cleanedReason,
    details: String(details).replace(/<[^>]*>/g, '').trim().slice(0, 1000),
    content: ad.title || ad.brandName || '',
    status: 'pending',
    priority: 'normal',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    resolvedAt: null,
    resolvedBy: null,
  });

  return { success: true, adId };
});

// ----------------------------------------------------------------------
// 9. getSponsoredSearchResult (returns exact shape client expects)
// ----------------------------------------------------------------------
exports.getSponsoredSearchResult = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { query } = data;
    if (!query || typeof query !== 'string') throw new functions.https.HttpsError('invalid-argument', 'query must be a string.');

    let userProfile = {};
    try {
      const userSnap = await admin.firestore().collection('users').doc(uid).get();
      if (userSnap.exists) userProfile = userSnap.data();
    } catch (err) {
      functions.logger.warn('Ad targeting profile read failed; using defaults', { uid, error: err.message });
    }

    const adsSnapshot = await admin.firestore().collection('ads')
      .where('placements', 'array-contains', 'search')
      .where('active', '==', true)
      .orderBy('priority', 'desc')
      .limit(20)
      .get();

    let bestAd = null;
    let bestScore = -1;
    const queryLower = query.toLowerCase();
    const now = new Date();
    const withinSchedule = (value) => {
      const date = value?.toDate ? value.toDate() : (value instanceof Date ? value : null);
      return !date || (date <= now);
    };
    const notExpired = (value) => {
      const date = value?.toDate ? value.toDate() : (value instanceof Date ? value : null);
      return !date || (date >= now);
    };

    adsSnapshot.docs.forEach(doc => {
      const ad = doc.data();
      if (!withinSchedule(ad.startDate) || !notExpired(ad.endDate)) return;
      const keywords = (ad.keywords || []).map((kw) => String(kw).toLowerCase());
      const matchCount = keywords.filter(kw => kw && queryLower.includes(kw)).length;
      // Ads without keywords are valid catch-all inventory; keep them with a
      // neutral score so the priority ordering still applies.
      const relevance = matchCount > 0 ? matchCount : 0.5;

      if (ad.targetAgeMin && userProfile.age < ad.targetAgeMin) return;
      if (ad.targetAgeMax && userProfile.age > ad.targetAgeMax) return;
      if (ad.targetCountry && userProfile.country && ad.targetCountry !== userProfile.country) return;

      const score = relevance + (ad.priority || 0) * 0.1;
      if (score > bestScore) {
        bestScore = score;
        bestAd = { id: doc.id, ...ad };
      }
    });

    if (!bestAd) return { sponsoredResult: null };

    admin.firestore().collection('ad_impressions').add({
      adId: bestAd.id, userId: uid, placement: 'search', query,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    }).catch((e) => logger.warn('Ad impression write failed', { error: e.message }));

    return {
      sponsoredResult: {
        type: bestAd.adType || 'post',
        id: bestAd.id,
        data: {
          title: bestAd.title,
          description: bestAd.description,
          imageUrl: bestAd.mediaUrl || bestAd.imageUrl,
          link: bestAd.url || bestAd.link,
        },
      },
    };
  } catch (err) { throw handleError(err); }
});

async function _applyStripeReversal({
  db,
  eventType,
  objectId,
  customerId = null,
  paymentIntentId = null,
  refundAmountCents = 0,
  reason = '',
  metadata = {},
  isDispute = false,
}) {
  const reversalCents = Math.max(0, Math.round(Number(refundAmountCents) || 0));
  if (!objectId || reversalCents <= 0) return;

  let userId = metadata?.userId || null;
  if (!userId && customerId) {
    const custSnap = await db.collection('users_private').where('stripeCustomerId', '==', customerId).limit(1).get();
    if (!custSnap.empty) userId = custSnap.docs[0].id;
  }

  const revRef = db.collection('platform_revenue').doc(`reversal_${eventType}_${objectId}`);
  const clawbackCoinsRequested = usdCentsToCoins(reversalCents);

  await createFirestoreTransaction(async (t) => {
    const revSnap = await t.get(revRef);
    if (revSnap.exists) return;

    let coinsClawedBack = 0;
    let unrecoveredCoins = clawbackCoinsRequested;

    if (userId) {
      const { coins: currentCoins, lockedCoins } = await readCoinBalance(t, userId, { fallbackToPublic: true });
      const available = Math.max(0, currentCoins - Math.max(0, lockedCoins));
      coinsClawedBack = Math.min(available, clawbackCoinsRequested);
      unrecoveredCoins = Math.max(0, clawbackCoinsRequested - coinsClawedBack);

      if (coinsClawedBack > 0) {
        const nextCoins = Math.max(0, currentCoins - coinsClawedBack);
        writeCoinBalance(t, userId, { coins: nextCoins });
        const txRef = db.collection('coin_transactions').doc();
        t.set(txRef, {
          userId,
          type: 'debit',
          amount: coinsClawedBack,
          reason: isDispute ? 'chargeback_clawback' : 'refund_clawback',
          metadata: { eventType, objectId, paymentIntentId, refundAmountCents: reversalCents },
          idempotencyKey: `reversal_${eventType}_${objectId}`,
          balanceAfter: nextCoins,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        });
        createLedgerEntry(t, `users:${userId}`, 'system:coin_supply', coinsClawedBack, {
          reason: isDispute ? 'chargeback_clawback' : 'refund_clawback',
          transactionId: txRef.id,
        });
        t.set(db.collection('system').doc('coin_supply'), {
          totalCoins: admin.firestore.FieldValue.increment(-coinsClawedBack),
        }, { merge: true });
      }

      if (isDispute || unrecoveredCoins > 0) {
        t.set(db.collection('users_private').doc(userId), {
          payoutHold: true,
          disputeHoldReason: reason || eventType,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        t.set(db.collection('admin_notifications').doc(`rev_${eventType}_${objectId}`), {
          type: isDispute ? 'stripe_dispute_alert' : 'stripe_refund_shortfall',
          userId,
          objectId,
          paymentIntentId,
          reversalCents,
          clawbackCoinsRequested,
          coinsClawedBack,
          unrecoveredCoins,
          reason: reason || eventType,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }

    t.set(revRef, {
      type: isDispute ? 'charge_dispute' : 'charge_reversal',
      accountingCategory: 'reversal',
      eventType,
      objectId,
      userId: userId || null,
      customerId: customerId || null,
      paymentIntentId: paymentIntentId || null,
      grossCents: -reversalCents,
      netProfitCents: -reversalCents,
      clawbackCoinsRequested,
      coinsClawedBack,
      unrecoveredCoins,
      currency: 'usd',
      reason: reason || eventType,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
}

// ----------------------------------------------------------------------
// 10. Stripe Webhook – handle subscription events, payouts, etc.
// ----------------------------------------------------------------------
exports.stripeWebhook = functions.https.onRequest(async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const endpointSecret = getRuntimeConfig('STRIPE_WEBHOOK_SECRET', 'stripe.webhook_secret');
  const stripe = getStripe();
  if (!stripe || !endpointSecret) {
    res.status(503).send('Stripe webhook not configured');
    return;
  }
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.rawBody, sig, endpointSecret);
  } catch (err) {
    logger.error('Webhook signature verification failed', { error: err.message });
    res.status(400).send(`Webhook Error: ${err.message}`);
    return;
  }

  const db = admin.firestore();

  switch (event.type) {
    case 'invoice.payment_succeeded': {
      const invoice = event.data.object;
      const customerId = invoice.customer;
      // Find user by stripeCustomerId (stored on the private doc)
      const userQuery = await db.collection('users_private').where('stripeCustomerId', '==', customerId).limit(1).get();
      if (!userQuery.empty) {
        const userId = userQuery.docs[0].id;
        const subscriptionId = invoice.subscription;
        // `subscriptions` is keyed by uid (that is what the client and the
        // callables read). Keying it by the Stripe subscription id here would
        // create a phantom doc and leave the real one stale, so renewals would
        // never find the tier and would silently grant 0 coins.
        const subRef = db.collection('subscriptions').doc(userId);
        const subSnap = await subRef.get();
        const subData = subSnap.exists ? subSnap.data() : {};
        // Ignore an invoice for a superseded Stripe subscription.
        if (subData.stripeSubscriptionId && subscriptionId && subData.stripeSubscriptionId !== subscriptionId) {
          break;
        }
        await subRef.set({
          status: 'active',
          latestInvoice: invoice.id,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        const tier = subData.tier;
        const coinAmount = SUBSCRIPTION_TIERS[tier]?.coinsPerMonth || subData.coinsPerMonth || 0;
        const billingReason = invoice.billing_reason || '';
        const invoicePaid = invoice.paid === true || Number(invoice.amount_paid || 0) > 0;
        const grantsCoins = invoicePaid
          && (billingReason === 'subscription_cycle' || billingReason === 'manual');
        const invoiceGrossCents = Number(invoice.amount_paid || 0);
        const subCoinLiabilityCents = invoicePaid && coinAmount > 0
          ? coinsToUsdCents(coinAmount)
          : 0;
        const subEcon = computeCashEconomics({
          grossUsdCents: invoiceGrossCents,
          coinsLiabilityCents: subCoinLiabilityCents,
        });
        // Subscription cash revenue. Deterministic id = the Stripe invoice, so
        // a webhook redelivery cannot double-count MRR.
        await db.collection('platform_revenue').doc(`invoice_${invoice.id}`).set({
          type: 'subscription_invoice',
          accountingCategory: 'recognized_gross',
          userId,
          tier: subData.tier || null,
          invoiceId: invoice.id,
          subscriptionId: subscriptionId || null,
          grossCents: Number(invoice.amount_paid || 0),
          stripeFeeCents: subEcon.stripeFeeCents,
          reserveCents: subEcon.reserveCents,
          coinLiabilityCents: subEcon.coinsLiabilityCents,
          netRevenueCents: subEcon.netRevenueCents,
          netProfitCents: subEcon.netProfitCents,
          marginBps: subEcon.marginBps,
          currency: invoice.currency || 'usd',
          billingReason: invoice.billing_reason || null,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          // No TTL: a financial record is retained, never expired by Firestore.
        }, { merge: true });
        // Dedupe on the INVOICE, not the event id: Stripe redelivers the same
        // invoice with a different event id.
        const invoiceKey = `invoice_${invoice.id}`;
        const invoiceLedgerRef = db.collection('idempotency_ledger').doc(invoiceKey);
        if (coinAmount > 0 && grantsCoins) {
          // Grant idempotently, keyed on the Stripe invoice id so redelivered
          // webhook events can never double-credit.
          const ledgerRef = invoiceLedgerRef;
          const granted = await createFirestoreTransaction(async (t) => {
            const ledgerSnap = await t.get(ledgerRef);
            if (ledgerSnap.exists) return false;
            await creditSubscriptionCoins(t, {
              userId, tier, coinsPerMonth: coinAmount, idempotencyKey: invoiceKey,
            });
            t.set(ledgerRef, {
              function: 'stripeWebhook', userId, result: { success: true, coins: coinAmount },
              processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            });
            return true;
          });
          if (granted) {
            await enqueuePush(userId, {
              title: 'Subscription renewed',
              body: `You received ${coinAmount} coins!`,
              type: 'subscription_renewal',
            });
          }
        }
      }
      break;
    }

    case 'invoice.payment_failed': {
      // A failed renewal must revoke entitlement; otherwise premium features
      // and the monthly coin grant continue without payment.
      const invoice = event.data.object;
      const failedQuery = await db.collection('users_private')
        .where('stripeCustomerId', '==', invoice.customer).limit(1).get();
      if (!failedQuery.empty) {
        await db.collection('subscriptions').doc(failedQuery.docs[0].id).set({
          status: 'past_due',
          lastPaymentFailedAt: admin.firestore.FieldValue.serverTimestamp(),
          lastFailedInvoice: invoice.id || null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    case 'customer.subscription.updated': {
      // `cancel_at_period_end`, pause, and past-due transitions only arrive
      // here. Mirroring the Stripe status is what makes cancellation real.
      const subscription = event.data.object;
      const updatedQuery = await db.collection('users_private')
        .where('stripeCustomerId', '==', subscription.customer).limit(1).get();
      if (!updatedQuery.empty) {
        const rawStatus = String(subscription.status || 'inactive');
        const status = rawStatus === 'trialing' ? 'active' : rawStatus;
        const periodEnd = Number(subscription.current_period_end || 0);
        await db.collection('subscriptions').doc(updatedQuery.docs[0].id).set({
          status,
          cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
          ...(periodEnd ? { currentPeriodEnd: admin.firestore.Timestamp.fromMillis(periodEnd * 1000) } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    case 'account.application.deauthorized': {
      // A creator who disconnects the platform must stop looking payout-ready,
      // or every withdrawal requeues forever against a dead account.
      const account = event.data.object;
      const accountId = account?.id || account?.account;
      if (accountId) {
        const settingsQuery = await db.collection('payout_settings')
          .where('stripeAccountId', '==', accountId).limit(1).get();
        if (!settingsQuery.empty) {
          await settingsQuery.docs[0].ref.set({
            status: 'disconnected',
            payoutsEnabled: false,
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          }, { merge: true });
        }
      }
      break;
    }

    case 'account.updated': {
      // Stripe Connect onboarding completion. The creator's payout account is
      // only usable once Stripe reports `payouts_enabled`; `settleWithdrawal`
      // requires `payout_settings.status === 'ready'`, so this is what flips a
      // freshly-onboarded account from `onboarding` to `ready`. Without it the
      // status never changed and every withdrawal stalled as unpayable.
      const account = event.data.object;
      const accountId = account.id;
      const settingsQuery = await db.collection('payout_settings')
        .where('stripeAccountId', '==', accountId).limit(1).get();
      if (!settingsQuery.empty) {
        await settingsQuery.docs[0].ref.set({
          status: account.payouts_enabled ? 'ready' : 'onboarding',
          payoutsEnabled: !!account.payouts_enabled,
          chargesEnabled: !!account.charges_enabled,
          requirementsDue: account.requirements?.currently_due || [],
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    case 'customer.subscription.deleted': {
      const subscription = event.data.object;
      // Resolve the uid-keyed doc (see the invoice case above).
      const delQuery = await db.collection('users_private')
        .where('stripeCustomerId', '==', subscription.customer).limit(1).get();
      if (!delQuery.empty) {
        await db.collection('subscriptions').doc(delQuery.docs[0].id).set({
          status: 'canceled',
          endedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    case 'charge.refunded': {
      const charge = event.data.object || {};
      await _applyStripeReversal({
        db,
        eventType: 'refund',
        objectId: charge.id,
        customerId: charge.customer || null,
        paymentIntentId: charge.payment_intent || null,
        refundAmountCents: Number(charge.amount_refunded || charge.amount || 0),
        reason: charge.refunds?.data?.[0]?.reason || 'charge_refunded',
        metadata: charge.metadata || {},
        isDispute: false,
      });
      break;
    }

    case 'charge.dispute.created': {
      const dispute = event.data.object || {};
      await _applyStripeReversal({
        db,
        eventType: 'dispute',
        objectId: dispute.id,
        customerId: dispute.customer || null,
        paymentIntentId: dispute.payment_intent || null,
        refundAmountCents: Number(dispute.amount || 0),
        reason: dispute.reason || 'charge_dispute',
        metadata: dispute.metadata || {},
        isDispute: true,
      });
      break;
    }

    case 'charge.dispute.closed': {
      const dispute = event.data.object || {};
      if (dispute.status === 'won' && dispute.id) {
        const wonCents = Math.max(0, Math.round(Number(dispute.amount || 0)));
        await db.collection('platform_revenue').doc(`reversal_dispute_won_${dispute.id}`).set({
          type: 'charge_dispute_won',
          accountingCategory: 'reversal_recovery',
          objectId: dispute.id,
          paymentIntentId: dispute.payment_intent || null,
          grossCents: wonCents,
          netProfitCents: wonCents,
          currency: dispute.currency || 'usd',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    default:
      logger.info('Unhandled webhook event type', { type: event.type });
  }

  res.json({ received: true });
});

// ----------------------------------------------------------------------
// 11. SCHEDULED FUNCTIONS – coin audit using incremental counters (O(1))
// ----------------------------------------------------------------------
exports.auditCoins = functions.pubsub.schedule('every 24 hours').onRun(async (_context) => {
  try {
    const supplyDoc = await admin.firestore().collection('system').doc('coin_supply').get();
    const supplyTotal = supplyDoc.exists ? (supplyDoc.data().totalCoins || 0) : 0;

    // Reconcile the incremental supply counter against the authoritative sum of
    // every user balance. A server-side aggregate is a single index scan, so
    // this stays O(1) in result size even at large user counts. If the counter
    // drifts (a mint/burn path that forgot to bump it), the gap is reported
    // instead of being logged and trusted.
    if (typeof admin.firestore.AggregateField === 'undefined'
        || typeof admin.firestore().collection('users').aggregate !== 'function') {
      functions.logger.warn('Coin audit skipped: aggregate queries unavailable on this firebase-admin version.');
      return null;
    }

    const agg = await admin.firestore().collection('users_private')
      .aggregate({ total: admin.firestore.AggregateField.sum('coins') })
      .get();
    const balanceTotal = Number(agg.data().total) || 0;
    const drift = supplyTotal - balanceTotal;

    if (drift === 0) {
      functions.logger.info(`Coin audit OK: supply = balances = ${supplyTotal}`);
      return null;
    }

    functions.logger.error('Coin audit drift detected', { supplyTotal, balanceTotal, drift });
    await admin.firestore().collection('admin_notifications').add({
      type: 'coin_audit_drift',
      supplyTotal,
      balanceTotal,
      drift,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return null;
  } catch (err) {
    functions.logger.error('Coin audit failed:', err);
    return null;
  }
});

exports.recoverStuckWithdrawals = functions.pubsub.schedule('every 5 minutes').onRun(async (_context) => {
  try {
    const now = new Date();
    // Drain the whole stuck backlog in bounded pages so a large backlog is
    // released without an unbounded read or a >500-op batch (the old version
    // read every matching doc into a single batch, which throws once more than
    // 500 locks are stuck).
    let reset = 0;
    for (;;) {
      const staleDocs = await admin.firestore().collection('withdrawal_requests')
        .where('status', '==', 'processing')
        .where('lockExpiresAt', '<', now)
        .limit(400)
        .get();
      if (staleDocs.empty) break;

      const batch = admin.firestore().batch();
      staleDocs.forEach(doc => {
        batch.update(doc.ref, {
          status: 'pending',
          processingError: 'Lock expired – automatically reset',
          lockOwner: admin.firestore.FieldValue.delete(),
          lockExpiresAt: admin.firestore.FieldValue.delete(),
        });
      });
      await batch.commit();
      reset += staleDocs.size;
      if (staleDocs.size < 400) break;
    }
    if (reset > 0) {
      logger.info('Reset stuck withdrawal locks', { count: reset });
    }
    return null;
  } catch (err) {
    logger.error('Failed to recover stuck withdrawals', { error: err.message });
    return null;
  }
});
// ======================================================================
// 11. COIN PURCHASES, SUBSCRIPTIONS, PAYOUTS, ADS, VIDEO EVENTS
//     (client-facing callables that were referenced but never deployed)
// ======================================================================

// Coin packages and subscription tiers come from the shared levelConfig so the
// store UI, this callable and the Stripe price creation can never disagree.
const COIN_PACKAGES = require('./levelConfig.cjs').COIN_PACKAGES_BY_ID;
const SUBSCRIPTION_TIERS = require('./levelConfig.cjs').SUBSCRIPTION_TIERS;

const AD_REWARD_PER_30S = require('./levelConfig.cjs').AD_REWARD_COINS;
const MAX_ADS_PER_USER_PER_DAY = require('./levelConfig.cjs').MAX_ADS_PER_USER_PER_DAY;
const serverTS = () => admin.firestore.FieldValue.serverTimestamp();

/**
 * Credit a monthly subscription grant as a real double-entry transaction.
 * Shared by createSubscription (first month) and the invoice.payment_succeeded
 * webhook (renewals) so the ledger shape can never diverge between them.
 * Must run inside a Firestore transaction; idempotencyKey makes retries safe.
 */
async function creditSubscriptionCoins(t, { userId, tier, coinsPerMonth, idempotencyKey }) {
  if (!coinsPerMonth || coinsPerMonth <= 0) return null;
  const userRef = admin.firestore().collection('users').doc(userId);
  const userSnap = await t.get(userRef);
  if (!userSnap.exists) return null;
  const { coins: oldBalance } = await readCoinBalance(t, userId, { fallbackToPublic: true });
  const newBalance = oldBalance + coinsPerMonth;
  writeCoinBalance(t, userId, { coins: newBalance });

  const txRef = admin.firestore().collection('coin_transactions').doc();
  t.set(txRef, {
    userId, type: 'credit', amount: coinsPerMonth, reason: 'subscription',
    metadata: { tier }, idempotencyKey,
    balanceAfter: newBalance, createdAt: serverTS(),
    expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  });
  createLedgerEntry(t, 'system:coin_supply', `users:${userId}`, coinsPerMonth, {
    reason: 'subscription', transactionId: txRef.id,
  });
  const supplyRef = admin.firestore().collection('system').doc('coin_supply');
  t.set(supplyRef, { totalCoins: admin.firestore.FieldValue.increment(coinsPerMonth) }, { merge: true });
  return newBalance;
}

async function getOrCreateStripeCustomer(uid) {
  const stripe = getStripe();
  if (!stripe) throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
  const userRef = admin.firestore().collection('users').doc(uid);
  const privateRef = admin.firestore().collection('users_private').doc(uid);
  const [userSnap, privateSnap] = await Promise.all([userRef.get(), privateRef.get()]);
  if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
  if (privateSnap.data()?.stripeCustomerId) return { id: privateSnap.data().stripeCustomerId };
  // PII lives on users_private; the helper falls back to the legacy public doc.
  const email = await getUserEmail(uid);
  // Idempotent on the user: two concurrent first-time calls (double-tap
  // purchase + subscribe) used to create two Stripe customers, orphan the
  // first one (and anything attached to it), and overwrite the pointer.
  const customer = await stripe.customers.create(
    { email, metadata: { userId: uid } },
    { idempotencyKey: `cust_${uid}` }
  );
  await privateRef.set({ stripeCustomerId: customer.id }, { merge: true });
  return customer;
}

// ---------------------------------------------------------------
// PURCHASE COINS — real Stripe charge when a payment method is
// supplied; otherwise records the order for a provider callback.
// Idempotent + double-entry ledger + rate limited.
// ---------------------------------------------------------------
exports.purchaseCoins = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { packageId, paymentMethodId, deviceMetadata = {} } = data;
    const pkg = COIN_PACKAGES[packageId];
    if (!pkg) throw new functions.https.HttpsError('invalid-argument', 'Invalid coin package.');
    // No free coins: a real payment method is required for purchases.
    if (!paymentMethodId) {
      throw new functions.https.HttpsError('failed-precondition', 'A payment method is required to purchase coins.');
    }
    const stripe = getStripe();
    if (!stripe) {
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
    }
    await checkRateLimit(uid, 'purchaseCoins', 5, 60000);
    const key = generateIdempotencyKey(data.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // Charge the card BEFORE opening the transaction. A Stripe network call
    // inside the `createFirestoreTransaction` callback runs on every SDK retry
    // (up to 5x) and the callback can be retried after the charge already
    // settled, so the old shape re-charged on each attempt (masked only by
    // Stripe's idempotency key) and re-ran the whole money path on a
    // transaction-contention retry. Idempotency is now owned by the ledger row
    // inside the transaction; the charge itself is keyed by `pi_${key}`.
    const customer = await getOrCreateStripeCustomer(uid);
    const paymentIntent = await stripe.paymentIntents.create({
      amount: pkg.priceUsdCents,
      currency: 'usd',
      payment_method: paymentMethodId,
      customer: customer.id,
      confirm: true,
      off_session: true,
      metadata: { userId: uid, packageId },
    }, { idempotencyKey: `pi_${key}` });

    // Only credit coins for a charge that actually settled. `confirm: true`
    // with a card that needs 3DS returns `requires_action` (it does not
    // throw), and an async method returns `processing` — crediting either
    // would mint coins the user never paid for.
    if (!paymentIntent || paymentIntent.status !== 'succeeded') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Payment not completed (status: ${paymentIntent?.status || 'unknown'}). Please complete authentication and try again.`
      );
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const { coins: oldBalance } = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const newBalance = oldBalance + pkg.coins;
      writeCoinBalance(t, uid, { coins: newBalance });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid, type: 'credit', amount: pkg.coins, reason: 'purchase',
        metadata: { packageId, platform: deviceMetadata.platform || 'web', charged: !!paymentMethodId },
        idempotencyKey: key, balanceAfter: newBalance,
        createdAt: serverTS(), expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      createLedgerEntry(t, 'system:coin_supply', `users:${uid}`, pkg.coins, { reason: 'purchase', transactionId: txRef.id });

      const resultData = { success: true, newBalance, coinsAdded: pkg.coins, transactionId: txRef.id };
      t.set(ledgerRef, {
        function: 'purchaseCoins', userId: uid, result: resultData,
        processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      const supplyRef = admin.firestore().collection('system').doc('coin_supply');
      t.set(supplyRef, { totalCoins: admin.firestore.FieldValue.increment(pkg.coins) }, { merge: true });
      const coinEcon = computeCashEconomics({
        grossUsdCents: pkg.priceUsdCents,
        coinsLiabilityCents: coinsToUsdCents(pkg.coins),
      });
      // Real cash revenue, recorded in the same transaction as the coin grant
      // so a credited purchase can never be missing from the ledger.
      t.set(admin.firestore().collection('platform_revenue').doc(`coin_${key}`), {
        type: 'coin_purchase',
        accountingCategory: 'recognized_gross',
        userId: uid,
        packageId,
        grossCents: pkg.priceUsdCents,
        stripeFeeCents: coinEcon.stripeFeeCents,
        reserveCents: coinEcon.reserveCents,
        coinLiabilityCents: coinEcon.coinsLiabilityCents,
        netRevenueCents: coinEcon.netRevenueCents,
        netProfitCents: coinEcon.netProfitCents,
        marginBps: coinEcon.marginBps,
        currency: 'usd',
        stripePaymentIntentId: paymentIntent.id,
        idempotencyKey: key,
        createdAt: serverTS(),
        // No TTL: a financial record is retained, never expired by Firestore.
      });
      return resultData;
    });

    logEvent('purchase_coins_success', { uid, packageId, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// SUBSCRIPTIONS — status / create / cancel (Stripe-backed when
// configured; config-based tiers otherwise).
// ---------------------------------------------------------------
exports.getSubscriptionStatus = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const snap = await admin.firestore().collection('subscriptions').doc(uid).get();
    if (!snap.exists) return { success: true, active: false, tier: null, subscription: null };
    const sub = snap.data();
    const active = sub.status === 'active';
    return {
      success: true,
      active,
      tier: active ? (sub.tier || null) : null,
      subscription: {
        ...sub,
        currentPeriodEnd: sub.currentPeriodEnd?.toDate?.()?.toISOString?.() || sub.currentPeriodEnd || null,
        createdAt: sub.createdAt?.toDate?.()?.toISOString?.() || null,
      },
    };
  } catch (err) { throw handleError(err); }
});

exports.createSubscription = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { tier, paymentMethodId } = data;
    const tierCfg = SUBSCRIPTION_TIERS[tier];
    if (!tierCfg) throw new functions.https.HttpsError('invalid-argument', 'Invalid subscription tier.');
    // No free subscriptions: a real payment method + Stripe are required.
    if (!paymentMethodId) {
      throw new functions.https.HttpsError('failed-precondition', 'A payment method is required to subscribe.');
    }
    const stripe = getStripe();
    if (!stripe) {
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
    }
    await checkRateLimit(uid, 'createSubscription', 5, 60000);
    const key = generateIdempotencyKey(data.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // All Stripe network calls run BEFORE the transaction. Supply explicit
    // Stripe idempotency keys derived from `key` so a transient retry never
    // creates duplicate prices or subscriptions.
    const price = await stripe.prices.create({
      unit_amount: tierCfg.priceUsdCents,
      currency: 'usd',
      recurring: { interval: 'month' },
      product_data: { name: `Arvdoul ${tier.charAt(0).toUpperCase() + tier.slice(1)}` },
    }, { idempotencyKey: `sub_price_${key}` });
    const customer = await getOrCreateStripeCustomer(uid);
    try {
      await stripe.paymentMethods.attach(paymentMethodId, { customer: customer.id }, { idempotencyKey: `sub_pm_${key}` });
    } catch (attachErr) {
      if (!String(attachErr?.message || '').toLowerCase().includes('already attached')) {
        throw attachErr;
      }
    }
    await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: paymentMethodId } });
    // `error_if_incomplete` charges the first invoice off-session and THROWS
    // if the card cannot be charged (declined, needs 3DS).
    // One live subscription per user. Without this check a second tap (fresh
    // idempotency key) created a SECOND Stripe subscription, overwrote
    // subscriptions/{uid}, and left the first one billing invisibly — the app
    // could neither show nor cancel it.
    const existingSubSnap = await admin.firestore().collection('subscriptions').doc(uid).get();
    if (existingSubSnap.exists && existingSubSnap.data().status === 'active') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `You already have an active ${existingSubSnap.data().tier || ''} subscription. Cancel it before starting a new one.`
      );
    }
    const sub = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: price.id }],
      payment_behavior: 'error_if_incomplete',
      metadata: { userId: uid, tier },
    }, { idempotencyKey: `sub_create_${key}` });
    if (!sub || (sub.status !== 'active' && sub.status !== 'trialing')) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Subscription not active (status: ${sub?.status || 'unknown'}). Please complete payment and try again.`
      );
    }
    const stripeSubscriptionId = sub.id;
    const latestInvoiceId = typeof sub.latest_invoice === 'string'
      ? sub.latest_invoice
      : (sub.latest_invoice?.id || null);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const subRef = admin.firestore().collection('subscriptions').doc(uid);

      // Credit first month coins FIRST (same double-entry path as purchases).
      // `creditSubscriptionCoins` reads `users/{uid}`; a `t.set()` before that
      // read would violate Firestore's read-before-write rule and throw, so the
      // read must precede the subscription-doc write.
      await creditSubscriptionCoins(t, {
        userId: uid, tier, coinsPerMonth: tierCfg.coinsPerMonth, idempotencyKey: `${key}_first`,
      });

      t.set(subRef, {
        userId: uid, tier, status: 'active', cancelAtPeriodEnd: false,
        coinsPerMonth: tierCfg.coinsPerMonth,
        latestInvoice: latestInvoiceId,
        currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        stripeSubscriptionId, createdAt: serverTS(), updatedAt: serverTS(),
      });

      if (latestInvoiceId) {
        const subEcon = computeCashEconomics({
          grossUsdCents: tierCfg.priceUsdCents,
          coinsLiabilityCents: coinsToUsdCents(tierCfg.coinsPerMonth),
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`invoice_${latestInvoiceId}`), {
          type: 'subscription_invoice',
          accountingCategory: 'recognized_gross',
          userId: uid,
          tier,
          invoiceId: latestInvoiceId,
          subscriptionId: stripeSubscriptionId,
          grossCents: tierCfg.priceUsdCents,
          stripeFeeCents: subEcon.stripeFeeCents,
          reserveCents: subEcon.reserveCents,
          coinLiabilityCents: subEcon.coinsLiabilityCents,
          netRevenueCents: subEcon.netRevenueCents,
          netProfitCents: subEcon.netProfitCents,
          marginBps: subEcon.marginBps,
          currency: 'usd',
          billingReason: 'subscription_create',
          createdAt: serverTS(),
        }, { merge: true });
      }

      const resultData = { success: true, tier, stripeSubscriptionId };
      t.set(ledgerRef, {
        function: 'createSubscription', userId: uid, result: resultData,
        processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });

    logEvent('subscription_created', { uid, tier });
    return result;
  } catch (err) { throw handleError(err); }
});

exports.cancelSubscription = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const key = generateIdempotencyKey(data.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // Read the subscription + schedule cancel_at_period_end in Stripe BEFORE the
    // transaction so a Firestore conflict retry never fires duplicate Stripe calls.
    const subRef = admin.firestore().collection('subscriptions').doc(uid);
    const subSnap = await subRef.get();
    if (!subSnap.exists) throw new functions.https.HttpsError('not-found', 'No active subscription.');
    const stripeSubscriptionId = subSnap.data().stripeSubscriptionId;
    const stripe = getStripe();
    if (stripeSubscriptionId && stripe) {
      try {
        await stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: true });
      } catch (stripeErr) {
        // Non-fatal: still mark cancelAtPeriodEnd locally; Stripe webhook reconciles.
        logEvent('stripe_cancel_failed', { uid, error: stripeErr.message });
      }
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }
      const freshSub = await t.get(subRef);
      if (!freshSub.exists) throw new functions.https.HttpsError('not-found', 'No active subscription.');
      const subData = freshSub.data() || {};
      const periodEnd = subData.currentPeriodEnd?.toDate?.() || (subData.currentPeriodEnd ? new Date(subData.currentPeriodEnd) : null);
      const stillInPeriod = periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now();
      // Keep status `'active'` while `cancelAtPeriodEnd: true` until the billing
      // period expires and Stripe's `customer.subscription.deleted` webhook sets
      // `status: 'canceled'`.
      const nextStatus = subData.status === 'active' && stillInPeriod ? 'active' : 'canceled';
      t.update(subRef, {
        status: nextStatus,
        cancelAtPeriodEnd: true,
        canceledAt: serverTS(),
        updatedAt: serverTS(),
      });

      const resultData = {
        success: true,
        status: nextStatus,
        cancelAtPeriodEnd: true,
        message: 'Subscription will end at the current period.',
      };
      t.set(ledgerRef, {
        function: 'cancelSubscription', userId: uid, result: resultData,
        processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });
    return result;
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// CREATOR PAYOUTS (Stripe Express onboarding + settings)
// ---------------------------------------------------------------
function sanitizePayoutReturnUrl(rawUrl) {
  const fallback = 'https://arvdoul.app/payouts';
  if (!rawUrl || typeof rawUrl !== 'string') return fallback;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isLocal = (host === 'localhost' || host === '127.0.0.1') && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
    const isTrustedHttps = parsed.protocol === 'https:' && (
      host === 'arvdoul.app' ||
      host.endsWith('.arvdoul.app') ||
      host.endsWith('.run.app') ||
      host.endsWith('.web.app') ||
      host.endsWith('.firebaseapp.com')
    );
    return (isLocal || isTrustedHttps) ? parsed.toString() : fallback;
  } catch {
    return fallback;
  }
}

exports.getPayoutSettings = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const snap = await admin.firestore().collection('payout_settings').doc(uid).get();
    return { success: true, settings: snap.exists ? snap.data() : null };
  } catch (err) { throw handleError(err); }
});

exports.createPayoutAccount = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { countryCode = 'US', returnUrl } = data || {};
    await checkRateLimit(uid, 'createPayoutAccount', 5, 60000);
    await assertCreatorStanding(uid);
    const stripe = getStripe();
    if (!stripe) throw new functions.https.HttpsError('failed-precondition', 'Payouts are not configured yet.');

    const payoutSettingsRef = admin.firestore().collection('payout_settings').doc(uid);
    const [userSnap, settingsSnap] = await Promise.all([
      admin.firestore().collection('users').doc(uid).get(),
      payoutSettingsRef.get(),
    ]);
    if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

    const existingSettings = settingsSnap.exists ? (settingsSnap.data() || {}) : {};
    let accountId = existingSettings.stripeAccountId || null;
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        country: countryCode,
        email: await getUserEmail(uid),
        capabilities: { transfers: { requested: true } },
        metadata: { userId: uid },
      });
      accountId = account.id;
    }

    const refreshUrl = sanitizePayoutReturnUrl(returnUrl);
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: refreshUrl,
      return_url: refreshUrl,
      type: 'account_onboarding',
    });

    await payoutSettingsRef.set({
      stripeAccountId: accountId,
      status: existingSettings.status === 'ready' ? 'ready' : 'onboarding',
      onboardingUrl: link.url,
      updatedAt: serverTS(),
    }, { merge: true });

    logEvent('payout_account_created', { uid, accountId, reused: Boolean(existingSettings.stripeAccountId) });
    return { success: true, onboardingUrl: link.url, accountId };
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// ADS — serve the highest-priority active ad for a placement,
// and reward coins for completed ad views (idempotent).
// ---------------------------------------------------------------
exports.getAd = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { placement, context: adContext = {} } = data || {};
    if (!placement) throw new functions.https.HttpsError('invalid-argument', 'placement is required.');
    await checkRateLimit(uid, 'getAd', 30, 60000);

    const now = new Date();
    const requestedAdId = typeof adContext?.adId === 'string' ? adContext.adId.trim() : '';
    if (requestedAdId) {
      const adSnap = await admin.firestore().collection('ads').doc(requestedAdId).get();
      if (adSnap.exists) {
        const specific = { id: adSnap.id, ...adSnap.data() };
        const started = !specific.startDate?.toDate || specific.startDate.toDate() <= now;
        const notEnded = !specific.endDate?.toDate || specific.endDate.toDate() >= now;
        if (specific.active === true && started && notEnded) {
          return {
            success: true,
            ad: {
              id: specific.id, type: specific.type, media: specific.media, link: specific.link,
              title: specific.title, cta: specific.cta, advertiserId: specific.advertiserId,
            },
            cacheTTL: 300,
          };
        }
      }
    }

    const snap = await admin.firestore().collection('ads')
      .where('active', '==', true)
      .where('placements', 'array-contains', placement)
      .orderBy('priority', 'desc')
      .limit(5)
      .get();

    const candidates = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(a =>
        (!a.startDate || !a.startDate.toDate || a.startDate.toDate() <= now) &&
        (!a.endDate || !a.endDate.toDate || a.endDate.toDate() >= now)
      );
    if (candidates.length === 0) return { success: true, ad: null, cacheTTL: 300 };

    const ad = candidates[0];
    return {
      success: true,
      ad: {
        id: ad.id, type: ad.type, media: ad.media, link: ad.link,
        title: ad.title, cta: ad.cta, advertiserId: ad.advertiserId,
      },
      cacheTTL: 300,
    };
  } catch (err) { throw handleError(err); }
});

exports.watchAd = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { placement, adId, watchDurationSeconds } = data;
    if (!adId || !placement) throw new functions.https.HttpsError('invalid-argument', 'adId and placement are required.');
    if (!watchDurationSeconds || watchDurationSeconds < 5) {
      throw new functions.https.HttpsError('invalid-argument', 'watchDurationSeconds must be >= 5.');
    }
    await checkRateLimit(uid, 'watchAd', 20, 60000);

    // Rewarded ads must map to a real, active campaign. Without this check a
    // client could mint coins by inventing an adId, since the reward below is
    // granted unconditionally.
    const adSnap = await admin.firestore().collection('ads').doc(adId).get();
    const ad = adSnap.exists ? adSnap.data() : null;
    const now = new Date();
    const started = !ad?.startDate?.toDate || ad.startDate.toDate() <= now;
    const notEnded = !ad?.endDate?.toDate || ad.endDate.toDate() >= now;
    if (!ad || ad.active !== true || !started || !notEnded) {
      throw new functions.https.HttpsError('not-found', 'Ad campaign not found or inactive.');
    }

    // Daily cap, applied only once the campaign is proven real so an invalid
    // adId cannot burn the caller's budget. The per-minute rate limit alone
    // lets an account claim 20 ads/min all day, each minting coins; this
    // consumes the shared daily ad budget (the same lever the client shows).
    await enforceDailyLimit(uid, 1, 'ad', MAX_ADS_PER_USER_PER_DAY);

    // Clamp the client-supplied watch time so a forged duration cannot inflate
    // the reward beyond a real rewarded-ad session, then floor the reward at
    // one full reward. The advertised rate is "AD_REWARD_PER_30S coins per 30s"
    // (CoinsScreen / SponsoredPostCard render the same 30s unit), so a
    // sub-30s claim must still pay exactly one unit — the old
    // `Math.max(REWARD, floor(s/30)*REWARD)` paid the floor of a shorter
    // window, i.e. zero, contradicting the displayed "+N coins per 30s".
    // A rewarded ad is a fixed 30s unit; paying per client-reported seconds let
    // a forged `duration: 120` mint 4x the advertised rate, and a missing value
    // produced NaN (the balance write then failed outright). One verified
    // impression = one unit, and the daily-cap argument below is the unit count.
    const MAX_AD_WATCH_SECONDS = 120;
    const reportedSeconds = Number(watchDurationSeconds);
    if (!Number.isFinite(reportedSeconds) || reportedSeconds <= 0) {
      throw new functions.https.HttpsError('invalid-argument', 'watchDurationSeconds must be a positive number.');
    }
    const watchedSeconds = Math.min(reportedSeconds, MAX_AD_WATCH_SECONDS);
    const reward = AD_REWARD_PER_30S;
    const key = generateIdempotencyKey(data.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const adRef = admin.firestore().collection('ads').doc(adId);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const [userSnap, adTxSnap] = await Promise.all([
        t.get(admin.firestore().collection('users').doc(uid)),
        t.get(adRef),
      ]);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
      const adTxData = adTxSnap.exists ? adTxSnap.data() : ad;
      const coinLiabilityCents = Math.max(1, coinsToUsdCents(reward));
      const estimatedAdRevenueCents = Math.max(
        coinLiabilityCents + 1,
        Number(adTxData?.revenuePerViewCents) || (adTxData?.ecpmCents ? Math.round(Number(adTxData.ecpmCents) / 1000) : 2)
      );
      const campaignBudgetCents = Number(adTxData?.budgetCents || 0);
      const campaignSpentCents = Number(adTxData?.spentCents || 0);
      if (campaignBudgetCents > 0 && campaignSpentCents + estimatedAdRevenueCents > campaignBudgetCents) {
        throw new functions.https.HttpsError('failed-precondition', 'Ad campaign reward budget exhausted.');
      }

      const { coins: oldBalance } = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const newBalance = oldBalance + reward;
      writeCoinBalance(t, uid, { coins: newBalance });
      t.set(
        admin.firestore().collection('system').doc('coin_supply'),
        { totalCoins: admin.firestore.FieldValue.increment(reward) },
        { merge: true }
      );

      if (adTxSnap.exists && campaignBudgetCents > 0) {
        t.update(adRef, {
          spentCents: admin.firestore.FieldValue.increment(estimatedAdRevenueCents),
        });
      }

      t.set(admin.firestore().collection('platform_revenue').doc(`watch_${key}`), {
        type: 'ad_reward_spread',
        accountingCategory: 'reward_spread',
        userId: uid,
        adId,
        placement,
        coinsGranted: reward,
        grossCents: estimatedAdRevenueCents,
        coinLiabilityCents,
        netProfitCents: estimatedAdRevenueCents - coinLiabilityCents,
        currency: 'usd',
        createdAt: serverTS(),
      });

      const impRef = admin.firestore().collection('ad_impressions').doc();
      t.set(impRef, {
        userId: uid, adId, placement, watchDurationSeconds: watchedSeconds, reward,
        createdAt: serverTS(), expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
      const txRef = admin.firestore().collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid, type: 'credit', amount: reward, reason: 'ad_reward',
        metadata: { adId, placement }, idempotencyKey: key, balanceAfter: newBalance,
        createdAt: serverTS(), expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      createLedgerEntry(t, 'system:coin_supply', `users:${uid}`, reward, { reason: 'ad_reward', transactionId: txRef.id });

      const resultData = { success: true, coinsAdded: reward, newBalance };
      t.set(ledgerRef, {
        function: 'watchAd', userId: uid, result: resultData,
        processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });

    logEvent('ad_rewarded', { uid, adId, reward });
    // Claiming a rewarded ad grants XP (idempotent per ad impression key).
    await awardXpSafe(uid, 'ad_reward_claimed', { source: key });
    return result;
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// VIDEO EVENTS — status pipeline callbacks (created → processed →
// moderated → watermarked). Processing/moderation/playbackId transitions are
// server/admin-authoritative so owners cannot self-approve moderation or forge
// playback IDs.
// ---------------------------------------------------------------
exports.processVideoEvent = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { eventType, videoId, payload = {} } = data || {};
    if (!eventType || !videoId) throw new functions.https.HttpsError('invalid-argument', 'eventType and videoId are required.');

    const db = admin.firestore();
    const videoRef = db.collection('videos').doc(videoId);
    const postRef = db.collection('posts').doc(videoId);
    const [videoSnap, postSnap, callerIsAdmin] = await Promise.all([
      videoRef.get(),
      postRef.get(),
      checkIsAdmin(context),
    ]);
    if (!videoSnap.exists && !postSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Video not found.');
    }

    const ownerId = (videoSnap.exists && (videoSnap.data().userId || videoSnap.data().authorId)) ||
      (postSnap.exists && (postSnap.data().authorId || postSnap.data().userId));

    if (!callerIsAdmin && ownerId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Only the video owner or an admin can process events.');
    }

    const updates = {};
    const postUpdates = {};
    switch (eventType) {
      case 'video.created':
        updates.status = 'processing';
        updates.processingState = 'PROCESSING';
        postUpdates.status = 'processing';
        postUpdates.processingState = 'PROCESSING';
        break;
      case 'video.processed':
        if (!callerIsAdmin) {
          throw new functions.https.HttpsError('permission-denied', 'Only Mux webhooks or admins can finalize video processing.');
        }
        updates.status = 'ready';
        updates.processingState = 'PUBLISHED';
        postUpdates.status = 'published';
        postUpdates.processingState = 'PUBLISHED';
        if (payload.playbackId) {
          updates.muxPlaybackId = payload.playbackId;
          postUpdates.muxPlaybackId = payload.playbackId;
        }
        break;
      case 'video.moderated':
        if (!callerIsAdmin) {
          throw new functions.https.HttpsError('permission-denied', 'Only admins can update video moderation decisions.');
        }
        updates.moderationStatus = payload.approved ? 'approved' : 'rejected';
        postUpdates.moderationStatus = updates.moderationStatus;
        if (!payload.approved) {
          updates.status = 'failed';
          updates.isDeleted = true;
          updates.processingState = 'MODERATION_REJECTED';
          postUpdates.status = 'failed';
          postUpdates.isDeleted = true;
          postUpdates.processingState = 'MODERATION_REJECTED';
        }
        break;
      case 'video.watermarked':
        updates.watermarkStatus = 'done';
        postUpdates.watermarkStatus = 'done';
        break;
      default:
        throw new functions.https.HttpsError('invalid-argument', 'Unknown eventType.');
    }

    updates.updatedAt = serverTS();
    postUpdates.updatedAt = serverTS();
    const batch = db.batch();
    if (videoSnap.exists) batch.update(videoRef, updates);
    const canonicalPostId = (videoSnap.exists && videoSnap.data()?.canonicalPostId) || (postSnap.exists ? postSnap.id : null);
    if (canonicalPostId) {
      batch.update(db.collection('posts').doc(canonicalPostId), postUpdates);
    }
    await batch.commit();

    if (callerIsAdmin && (eventType === 'video.processed' || eventType === 'video.moderated')) {
      const { writeAudit } = require('./admin');
      await writeAudit(
        uid,
        `video_event_${eventType.replace(/\./g, '_')}`,
        canonicalPostId || videoId,
        { videoId, approved: eventType === 'video.moderated' ? Boolean(payload.approved) : undefined },
        'video',
      );
    }

    logEvent('video_event_processed', { uid, videoId, eventType, callerIsAdmin });
    return { success: true, videoId, eventType };
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// Marketplace purchase — server-authoritative coin debit + stock + order.
// Client-side stock writes are denied by rules (buyer != creator), so the
// whole purchase must happen here atomically.
// ----------------------------------------------------------------------
exports.purchaseMarketplaceItem = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { productId, orderId, idempotencyKey } = data || {};
    if (!productId) throw new functions.https.HttpsError('invalid-argument', 'productId required.');
    await checkRateLimit(uid, 'marketplacePurchase', 10, 60000);

    // The idempotency key must be stable across retries of the SAME purchase
    // intent or a network retry double-debits and double-decrements stock.
    // Prefer the caller-supplied key (or a client-generated orderId); only fall
    // back to a random key for direct API callers, never `Date.now()`.
    const key = generateIdempotencyKey(
      idempotencyKey || orderId || `mp-${uid}-${productId}-${uuidv4()}`
    );
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const db = admin.firestore();
      const productRef = db.collection('marketplace_items').doc(productId);
      const productSnap = await t.get(productRef);
      if (!productSnap.exists) throw new functions.https.HttpsError('not-found', 'Product not found.');
      const product = productSnap.data();
      if ((product.stock || 0) <= 0) {
        throw new functions.https.HttpsError('failed-precondition', 'This item is currently out of stock.');
      }

      const price = Number(product.priceCoins) || 0;
      if (price <= 0) throw new functions.https.HttpsError('invalid-argument', 'Product has no valid coin price.');

      const sellerId = product.creatorId || null;
      if (!sellerId) throw new functions.https.HttpsError('failed-precondition', 'This listing has no seller and cannot be purchased.');
      if (sellerId === uid) throw new functions.https.HttpsError('invalid-argument', 'You cannot purchase your own listing.');

      const userRef = db.collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
      const buyerBal = await readCoinBalance(t, uid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: buyerBal.coins, lockedCoins: buyerBal.lockedCoins });
      if (available < price) {
        throw new functions.https.HttpsError('failed-precondition', `Insufficient Arvdoul Coins. You need ${price} coins, but have ${available}.`);
      }

      const sellerRef = db.collection('users').doc(sellerId);
      const sellerSnap = await t.get(sellerRef);
      if (!sellerSnap.exists) throw new functions.https.HttpsError('failed-precondition', 'The seller account is unavailable.');

      // 1. Move the coins buyer -> seller. The marketplace is 0% fee (see
      //    MarketplaceScreen copy), so the seller receives the full price and
      //    total supply is unchanged. The old path debited the buyer and
      //    burned the coins from system/coin_supply, so every purchase
      //    destroyed value and the seller was never paid.
      const sellerBal = await readCoinBalance(t, sellerId, { fallbackToPublic: true });
      const newBalance = buyerBal.coins - price;
      const sellerNewBalance = sellerBal.coins + price;
      writeCoinBalance(t, uid, { coins: newBalance, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      writeCoinBalance(t, sellerId, { coins: sellerNewBalance, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

      const txRef = db.collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid, type: 'debit', amount: price,
        reason: 'marketplace_purchase',
        relatedUserId: sellerId,
        metadata: { productId, productTitle: product.title || '' },
        idempotencyKey: key, balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      const saleRef = db.collection('coin_transactions').doc();
      t.set(saleRef, {
        userId: sellerId, type: 'credit', amount: price,
        reason: 'marketplace_sale',
        relatedUserId: uid,
        metadata: { productId, productTitle: product.title || '', orderId: key },
        idempotencyKey: `${key}_seller`, balanceAfter: sellerNewBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      createLedgerEntry(t, `users:${uid}`, `users:${sellerId}`, price, { reason: 'marketplace_purchase', transactionId: txRef.id });

      // 2. Stock + sales
      t.update(productRef, {
        stock: admin.firestore.FieldValue.increment(-1),
        salesCount: admin.firestore.FieldValue.increment(1),
      });

      // 3. Order (matches firestore.rules: buyerId top-level)
      const orderRef = db.collection('orders').doc();
      const orderData = {
        orderId: orderRef.id,
        productId,
        productTitle: product.title || '',
        product,
        buyerId: uid,
        sellerId,
        purchasedAt: admin.firestore.FieldValue.serverTimestamp(),
        amountPaidCoins: price,
        downloadUrl: product.downloadUrl || null,
        status: 'Completed',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      t.set(orderRef, orderData);

      const resultData = {
        success: true,
        order: { id: orderRef.id, ...orderData, purchasedAt: new Date().toISOString() },
        newBalance,
        transactionId: txRef.id,
      };
      t.set(ledgerRef, {
        function: 'purchaseMarketplaceItem',
        userId: uid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });

    logEvent('marketplace_purchase_success', { uid, productId, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 14. sendLiveGift – server-authoritative live-stream gift.
//
// The client (`liveService.sendLiveGift`) used to debit the sender via
// `spendCoins` (coins -> system:coin_supply) and then `addDoc` a
// `live_gifts` row, but it NEVER credited the streamer. Every live gift
// therefore destroyed the coins: the sender's balance dropped, the
// streamer's never rose, and `live_streams.stats.coinsEarned` was
// incremented client-side (forgeable) with no ledger behind it. The
// `live_gifts` rule is `write: if false`, so that client write was denied
// outright — the gift silently vanished after the debit.
//
// Gifts now move real value in ONE server transaction: sender -> streamer,
// priced from the shared GIFT_VALUES table, with the same abuse gates as
// `sendGift`. A client cannot name the price or the recipient.
// ----------------------------------------------------------------------
exports.sendLiveGift = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { streamId, giftType, idempotencyKey } = data || {};
    if (!streamId || typeof streamId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
    }
    if (!giftType || typeof giftType !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'giftType is required.');
    }

    // Price comes ONLY from the shared table — a client cannot name the cost.
    const giftValue = DEFAULT_GIFT_TYPES[giftType];
    if (!giftValue) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }
    const { fee: giftPlatformFee, net: giftNet } = splitGiftValue(giftValue);

    await checkRateLimit(senderUid, 'sendLiveGift', 30, 60000);
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // Fraud gate runs before the transaction (the helper opens its own
    // transaction, and Firestore does not allow nested transactions).
    const streamPre = await admin.firestore().collection('live_streams').doc(streamId).get();
    if (streamPre.exists && streamPre.data().userId) {
      await checkMutualTransfer(senderUid, streamPre.data().userId, giftValue);
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const streamRef = admin.firestore().collection('live_streams').doc(streamId);
      const senderRef = admin.firestore().collection('users').doc(senderUid);
      const [streamSnap, senderSnap] = await Promise.all([t.get(streamRef), t.get(senderRef)]);
      if (!streamSnap.exists) throw new functions.https.HttpsError('not-found', 'Stream not found.');
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');

      const stream = streamSnap.data();
      if (stream.status !== 'live') throw new functions.https.HttpsError('failed-precondition', 'Stream is not live.');
      if (!stream.monetization?.giftsEnabled) {
        throw new functions.https.HttpsError('failed-precondition', 'Gifts are disabled for this stream.');
      }
      const recipientUid = stream.userId;
      if (!recipientUid) throw new functions.https.HttpsError('internal', 'Stream has no owner.');
      if (recipientUid === senderUid) {
        throw new functions.https.HttpsError('invalid-argument', 'Cannot gift your own stream.');
      }

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < giftValue) {
        throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');
      }

      const recipientRef = admin.firestore().collection('users').doc(recipientUid);
      const recipientSnap = await t.get(recipientRef);
      if (!recipientSnap.exists) throw new functions.https.HttpsError('not-found', 'Streamer not found.');
      await assertGiftPolicyAllowed(recipientUid, senderUid, {
        recipientData: recipientSnap.data(),
        transaction: t,
      });

      const recipientBal = await readCoinBalance(t, recipientUid, { fallbackToPublic: true });
      const senderNewBalance = senderBal.coins - giftValue;
      const recipientNewBalance = recipientBal.coins + giftNet;
      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      writeCoinBalance(t, recipientUid, { coins: recipientNewBalance });

      t.update(streamRef, {
        'stats.totalGifts': admin.firestore.FieldValue.increment(1),
        'stats.coinsEarned': admin.firestore.FieldValue.increment(giftNet),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const giftRef = admin.firestore().collection('live_gifts').doc();
      const liveGiftTS = admin.firestore.FieldValue.serverTimestamp();
      t.set(giftRef, {
        streamId,
        senderId: senderUid,
        recipientId: recipientUid,
        giftType,
        coinValue: giftValue,
        creatorNetCoins: giftNet,
        platformFeeCoins: giftPlatformFee,
        idempotencyKey: key,
        createdAt: liveGiftTS,
      });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      const rxTxRef = admin.firestore().collection('coin_transactions').doc();
      const liveGiftExpireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      t.set(txRef, {
        userId: senderUid, type: 'debit', amount: giftValue, reason: 'live_gift',
        relatedUserId: recipientUid, metadata: { streamId, giftType },
        idempotencyKey: key, balanceAfter: senderNewBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: liveGiftExpireAt,
      });
      t.set(rxTxRef, {
        userId: recipientUid, type: 'credit', amount: giftNet, reason: 'live_gift',
        relatedUserId: senderUid, metadata: { streamId, giftType },
        idempotencyKey: `${key}_rx`, balanceAfter: recipientNewBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: liveGiftExpireAt,
      });

      createLedgerEntry(t, `users:${senderUid}`, `users:${recipientUid}`, giftNet, {
        reason: 'live_gift', streamId, giftType, transactionId: giftRef.id,
      });
      if (giftPlatformFee > 0) {
        createLedgerEntry(t, `users:${senderUid}`, 'platform:gift_commission', giftPlatformFee, {
          reason: 'gift_commission', streamId, giftType, transactionId: giftRef.id,
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`gift_${giftRef.id}`), {
          type: 'gift_commission', senderId: senderUid, creatorId: recipientUid,
          streamId, grossCoins: giftValue, feeCoins: giftPlatformFee,
          creatorNetCoins: giftNet, currency: 'coins', createdAt: liveGiftTS,
        });
      }
      t.set(admin.firestore().collection('creator_earnings_ledger').doc(), {
        creatorId: recipientUid, sourceType: 'gift', sourceId: giftRef.id,
        streamId, grossCoins: giftValue, platformFeeCoins: giftPlatformFee,
        netCoins: giftNet, currency: 'coins', createdAt: liveGiftTS,
      });
      t.set(admin.firestore().collection('users').doc(recipientUid), {
        totalEarned: admin.firestore.FieldValue.increment(giftNet),
        lifetimeCoinsEarned: admin.firestore.FieldValue.increment(giftNet),
      }, { merge: true });

      const resultData = { success: true, newBalance: senderNewBalance, giftId: giftRef.id, recipientId: recipientUid, coinValue: giftValue };
      t.set(ledgerRef, {
        function: 'sendLiveGift',
        userId: senderUid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    const isFreshLiveGift = Boolean(result?._freshCommit);
    if (isFreshLiveGift) {
      delete result._freshCommit;
      enqueuePush(result.recipientId, {
        title: 'New live gift!',
        body: `You received a ${giftType} gift worth ${giftValue} coins`,
        type: 'gift_received',
        data: { from: senderUid, streamId, giftType },
      }).catch((e) => logger.warn('Gift notification failed', { error: e.message }));
    }

    logEvent('live_gift_sent', { sender: senderUid, streamId, giftType, value: giftValue });
    await awardXpSafe(senderUid, 'gift_sent', { source: result.giftId });
    if (result && result.recipientId && result.recipientId !== senderUid) {
      await awardXpSafe(result.recipientId, 'gift_received', { source: result.giftId });
    }
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 15. sendLiveTip – server-authoritative live-stream tip.
//
// Same defect class as sendLiveGift: the client debited the sender and
// wrote an unreadable `live_tips` row, but the streamer was never
// credited. Tips now transfer real coins sender -> streamer in one
// transaction, with the stream's own TIPS.MIN/MAX bounds enforced
// server-side.
// ----------------------------------------------------------------------
const LIVE_TIP_MIN = 1;
const LIVE_TIP_MAX = 1000;

exports.sendLiveTip = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { streamId, amount, idempotencyKey } = data || {};
    if (!streamId || typeof streamId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < LIVE_TIP_MIN || amount > LIVE_TIP_MAX) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be between ${LIVE_TIP_MIN} and ${LIVE_TIP_MAX}.`);
    }

    await checkRateLimit(senderUid, 'sendLiveTip', 10, 60000);
    await enforceDailyLimit(senderUid, amount, 'tipSent', 50000);
    await checkNewAccountAbuse(senderUid, amount);

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    // Fraud gate before the transaction (nested transactions are invalid).
    const streamPre = await admin.firestore().collection('live_streams').doc(streamId).get();
    if (streamPre.exists && streamPre.data().userId) {
      await checkMutualTransfer(senderUid, streamPre.data().userId, amount);
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const streamRef = admin.firestore().collection('live_streams').doc(streamId);
      const senderRef = admin.firestore().collection('users').doc(senderUid);
      const [streamSnap, senderSnap] = await Promise.all([t.get(streamRef), t.get(senderRef)]);
      if (!streamSnap.exists) throw new functions.https.HttpsError('not-found', 'Stream not found.');
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');

      const stream = streamSnap.data();
      if (stream.status !== 'live') throw new functions.https.HttpsError('failed-precondition', 'Stream is not live.');
      if (!stream.monetization?.tipsEnabled) {
        throw new functions.https.HttpsError('failed-precondition', 'Tips are disabled for this stream.');
      }
      const recipientUid = stream.userId;
      if (!recipientUid) throw new functions.https.HttpsError('internal', 'Stream has no owner.');
      if (recipientUid === senderUid) {
        throw new functions.https.HttpsError('invalid-argument', 'Cannot tip your own stream.');
      }

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < amount) {
        throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');
      }

      const recipientRef = admin.firestore().collection('users').doc(recipientUid);
      const recipientSnap = await t.get(recipientRef);
      if (!recipientSnap.exists) throw new functions.https.HttpsError('not-found', 'Streamer not found.');
      await assertGiftPolicyAllowed(recipientUid, senderUid, {
        recipientData: recipientSnap.data(),
        transaction: t,
      });

      const recipientBal = await readCoinBalance(t, recipientUid, { fallbackToPublic: true });
      const senderNewBalance = senderBal.coins - amount;
      const recipientNewBalance = recipientBal.coins + amount;
      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      writeCoinBalance(t, recipientUid, { coins: recipientNewBalance });

      t.update(streamRef, {
        'stats.totalTips': admin.firestore.FieldValue.increment(1),
        'stats.coinsEarned': admin.firestore.FieldValue.increment(amount),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const tipRef = admin.firestore().collection('live_tips').doc();
      t.set(tipRef, {
        streamId,
        senderId: senderUid,
        recipientId: recipientUid,
        amount,
        idempotencyKey: key,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const txRef = admin.firestore().collection('coin_transactions').doc();
      const rxTxRef = admin.firestore().collection('coin_transactions').doc();
      const liveTipExpireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      t.set(txRef, {
        userId: senderUid, type: 'debit', amount, reason: 'live_tip',
        relatedUserId: recipientUid, metadata: { streamId },
        idempotencyKey: key, balanceAfter: senderNewBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: liveTipExpireAt,
      });
      t.set(rxTxRef, {
        userId: recipientUid, type: 'credit', amount, reason: 'live_tip',
        relatedUserId: senderUid, metadata: { streamId },
        idempotencyKey: `${key}_rx`, balanceAfter: recipientNewBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: liveTipExpireAt,
      });

      const liveTipTS = admin.firestore.FieldValue.serverTimestamp();
      t.set(admin.firestore().collection('creator_earnings_ledger').doc(), {
        creatorId: recipientUid,
        sourceType: 'tip',
        sourceId: tipRef.id,
        streamId,
        grossCoins: amount,
        platformFeeCoins: 0,
        netCoins: amount,
        currency: 'coins',
        createdAt: liveTipTS,
      });
      t.set(admin.firestore().collection('users').doc(recipientUid), {
        totalEarned: admin.firestore.FieldValue.increment(amount),
        lifetimeCoinsEarned: admin.firestore.FieldValue.increment(amount),
      }, { merge: true });

      createLedgerEntry(t, `users:${senderUid}`, `users:${recipientUid}`, amount, {
        reason: 'live_tip', streamId, transactionId: tipRef.id,
      });

      const resultData = { success: true, newBalance: senderNewBalance, tipId: tipRef.id, recipientId: recipientUid, amount };
      t.set(ledgerRef, {
        function: 'sendLiveTip',
        userId: senderUid,
        result: resultData,
        processedAt: liveTipTS,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    const isFreshLiveTip = Boolean(result?._freshCommit);
    if (isFreshLiveTip) {
      delete result._freshCommit;
      enqueuePush(result.recipientId, {
        title: 'You received a tip!',
        body: `You received a ${amount} coin tip`,
        type: 'tip_received',
        data: { from: senderUid, streamId, amount },
      }).catch((e) => logger.warn('Tip notification failed', { error: e.message }));
    }

    logEvent('live_tip_sent', { sender: senderUid, streamId, amount });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 16. sendVibeGift – server-authoritative coin gift on a Vibe
// ----------------------------------------------------------------------
async function isVibePairBlockedOrRestricted(uidA, uidB) {
  if (!uidA || !uidB || uidA === uidB) return false;
  const db = admin.firestore();
  const [b1, b2, r1, r2] = await db.getAll(
    db.doc(`blocks/${uidA}_${uidB}`),
    db.doc(`blocks/${uidB}_${uidA}`),
    db.doc(`restricts/${uidA}_${uidB}`),
    db.doc(`restricts/${uidB}_${uidA}`),
  );
  return b1.exists || b2.exists || r1.exists || r2.exists;
}

async function satisfiesVibePolicyScope(ownerId, viewerId, scope, storyData = {}) {
  if (!ownerId || !viewerId) return false;
  if (ownerId === viewerId) return true;
  const s = String(scope || 'everyone').toLowerCase();
  if (s === 'nobody' || s === 'private') return false;
  if (s === 'everyone' || s === 'public') return true;
  if (s === 'selected') {
    return Array.isArray(storyData.selectedUserIds) && storyData.selectedUserIds.includes(viewerId);
  }
  const db = admin.firestore();
  if (s === 'followers') {
    const f = await db.doc(`follows/${viewerId}_${ownerId}`).get();
    return f.exists;
  }
  if (s === 'connections') {
    const [f1, f2] = await db.getAll(
      db.doc(`follows/${viewerId}_${ownerId}`),
      db.doc(`follows/${ownerId}_${viewerId}`),
    );
    return f1.exists && f2.exists;
  }
  if (s === 'close_circle') {
    const cc = await db.doc(`users/${ownerId}/close_circle/${viewerId}`).get();
    return cc.exists;
  }
  return false;
}

exports.sendVibeGift = functions.https.onCall(async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    const { vibeId, giftType, idempotencyKey } = data || {};
    if (!vibeId || typeof vibeId !== 'string' || !giftType || typeof giftType !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'vibeId and giftType are required.');
    }

    const rawGiftConfig = getRuntimeConfig('APP_GIFT_TYPES', 'app.gift_types');
    const parsedGiftTypes = typeof rawGiftConfig === 'string'
      ? (() => { try { return JSON.parse(rawGiftConfig); } catch { return {}; } })()
      : (rawGiftConfig || {});
    const giftConfig = { ...DEFAULT_GIFT_TYPES, ...parsedGiftTypes };
    const giftValue = giftConfig[giftType];
    if (!giftValue || typeof giftValue !== 'number' || giftValue <= 0) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }

    await checkRateLimit(senderUid, 'sendVibeGift', 10, 60000);
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    const db = admin.firestore();
    const preStorySnap = await db.collection('stories').doc(vibeId).get();
    if (!preStorySnap.exists) {
      throw new functions.https.HttpsError('not-found', 'Vibe not found.');
    }
    const preStory = preStorySnap.data() || {};
    const preCreatorUid = preStory.userId;
    if (!preCreatorUid) {
      throw new functions.https.HttpsError('internal', 'Vibe has no creator.');
    }
    if (preCreatorUid === senderUid) {
      throw new functions.https.HttpsError('invalid-argument', 'You cannot gift your own Vibe.');
    }
    if (await isVibePairBlockedOrRestricted(senderUid, preCreatorUid)) {
      throw new functions.https.HttpsError('permission-denied', 'You cannot send a gift to this user.');
    }
    await checkMutualTransfer(senderUid, preCreatorUid, giftValue);

    // Pre-check audience and gift policy scopes outside the coin transaction.
    const canViewVibe = await satisfiesVibePolicyScope(preCreatorUid, senderUid, preStory.visibility || 'public', preStory);
    if (!canViewVibe) {
      throw new functions.https.HttpsError('permission-denied', 'You do not have access to this Vibe.');
    }
    const giftPolicy = preStory.whoCanSendGifts || (preStory.allowGifts === false ? 'nobody' : 'everyone');
    const canGiftVibe = await satisfiesVibePolicyScope(preCreatorUid, senderUid, giftPolicy, preStory);
    if (!canGiftVibe) {
      throw new functions.https.HttpsError('permission-denied', 'Gifts are restricted on this Vibe.');
    }

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = db.collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const senderRef = db.collection('users').doc(senderUid);
      const storyRef = db.collection('stories').doc(vibeId);
      const [senderSnap, storySnap] = await Promise.all([t.get(senderRef), t.get(storyRef)]);
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');
      if (!storySnap.exists) throw new functions.https.HttpsError('not-found', 'Vibe not found.');

      const storyData = storySnap.data() || {};
      const creatorUid = storyData.userId;
      if (!creatorUid) throw new functions.https.HttpsError('internal', 'Vibe has no creator.');
      if (creatorUid === senderUid) {
        throw new functions.https.HttpsError('invalid-argument', 'You cannot gift your own Vibe.');
      }
      if (storyData.isDeleted || storyData.status === 'removed' || storyData.status === 'expired' || storyData.moderationStatus === 'rejected') {
        throw new functions.https.HttpsError('failed-precondition', 'This Vibe is no longer active.');
      }
      const expiresMs = storyData.expiresAt?.toMillis?.() || 0;
      if (expiresMs && expiresMs <= Date.now()) {
        throw new functions.https.HttpsError('failed-precondition', 'This Vibe has expired.');
      }
      if (storyData.allowGifts === false || storyData.whoCanSendGifts === 'nobody') {
        throw new functions.https.HttpsError('permission-denied', 'Gifts are disabled on this Vibe.');
      }

      const creatorRef = db.collection('users').doc(creatorUid);
      const creatorSnap = await t.get(creatorRef);
      if (!creatorSnap.exists) throw new functions.https.HttpsError('not-found', 'Creator not found.');
      // The recipient's global gift policy is a floor over the per-Vibe scope.
      await assertGiftPolicyAllowed(creatorUid, senderUid, {
        recipientData: creatorSnap.data(),
        transaction: t,
      });

      const senderBal = await readCoinBalance(t, senderUid, { fallbackToPublic: true });
      const available = getAvailableBalance({ coins: senderBal.coins, lockedCoins: senderBal.lockedCoins });
      if (available < giftValue) {
        throw new functions.https.HttpsError('failed-precondition', 'Insufficient available coins.');
      }

      const { fee: giftPlatformFee, net: giftNet } = splitGiftValue(giftValue);
      const creatorBal = await readCoinBalance(t, creatorUid, { fallbackToPublic: true });
      const senderNewBalance = senderBal.coins - giftValue;
      const creatorNewBalance = creatorBal.coins + giftNet;

      writeCoinBalance(t, senderUid, { coins: senderNewBalance });
      writeCoinBalance(t, creatorUid, { coins: creatorNewBalance });

      t.update(storyRef, {
        'stats.gifts': admin.firestore.FieldValue.increment(1),
        'stats.giftCoins': admin.firestore.FieldValue.increment(giftValue),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const giftRecordRef = storyRef.collection('gifts').doc();
      const senderData = senderSnap.data() || {};
      const vibeGiftTS = admin.firestore.FieldValue.serverTimestamp();
      t.set(giftRecordRef, {
        senderId: senderUid,
        senderName: senderData.displayName || senderData.username || null,
        senderAvatar: senderData.photoURL || null,
        recipientId: creatorUid,
        vibeId,
        giftType,
        coins: giftValue,
        creatorNetCoins: giftNet,
        platformFeeCoins: giftPlatformFee,
        idempotencyKey: key,
        createdAt: vibeGiftTS,
      });

      const giftTxRef = db.collection('gift_transactions').doc();
      t.set(giftTxRef, {
        senderId: senderUid,
        receiverId: creatorUid,
        storyId: vibeId,
        vibeId,
        giftContext: 'vibe',
        giftType,
        value: giftValue,
        creatorNetCoins: giftNet,
        platformFeeCoins: giftPlatformFee,
        createdAt: vibeGiftTS,
        idempotencyKey: key,
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      const coinTxRef = db.collection('coin_transactions').doc();
      const creatorTxRef = db.collection('coin_transactions').doc();
      const vibeGiftExpireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      t.set(coinTxRef, {
        userId: senderUid,
        type: 'debit',
        amount: giftValue,
        reason: 'vibe_gift',
        relatedUserId: creatorUid,
        metadata: { vibeId, giftType },
        idempotencyKey: key,
        balanceAfter: senderNewBalance,
        createdAt: vibeGiftTS,
        expireAt: vibeGiftExpireAt,
      });
      t.set(creatorTxRef, {
        userId: creatorUid,
        type: 'credit',
        amount: giftNet,
        reason: 'vibe_gift_received',
        relatedUserId: senderUid,
        metadata: { vibeId, giftType },
        idempotencyKey: `${key}_rx`,
        balanceAfter: creatorNewBalance,
        createdAt: vibeGiftTS,
        expireAt: vibeGiftExpireAt,
      });

      createLedgerEntry(t, `users:${senderUid}`, `users:${creatorUid}`, giftNet, {
        reason: 'vibe_gift',
        vibeId,
        giftType,
        transactionId: giftTxRef.id,
      });
      if (giftPlatformFee > 0) {
        createLedgerEntry(t, `users:${senderUid}`, 'platform:gift_commission', giftPlatformFee, {
          reason: 'gift_commission',
          vibeId,
          giftType,
          transactionId: giftTxRef.id,
        });
        t.set(db.collection('platform_revenue').doc(`gift_${giftTxRef.id}`), {
          type: 'gift_commission',
          senderId: senderUid,
          creatorId: creatorUid,
          vibeId,
          grossCoins: giftValue,
          feeCoins: giftPlatformFee,
          creatorNetCoins: giftNet,
          currency: 'coins',
          createdAt: vibeGiftTS,
        });
      }
      t.set(db.collection('creator_earnings_ledger').doc(), {
        creatorId: creatorUid,
        sourceType: 'gift',
        sourceId: giftTxRef.id,
        vibeId,
        grossCoins: giftValue,
        platformFeeCoins: giftPlatformFee,
        netCoins: giftNet,
        currency: 'coins',
        createdAt: vibeGiftTS,
        expireAt: vibeGiftExpireAt,
      });
      t.set(db.collection('users').doc(creatorUid), {
        totalEarned: admin.firestore.FieldValue.increment(giftNet),
        lifetimeCoinsEarned: admin.firestore.FieldValue.increment(giftNet),
      }, { merge: true });

      const resultData = {
        success: true,
        newBalance: senderNewBalance,
        giftTxId: giftTxRef.id,
        giftId: giftRecordRef.id,
        receiverId: creatorUid,
        vibeId,
        giftType,
        coinValue: giftValue,
      };
      t.set(ledgerRef, {
        function: 'sendVibeGift',
        userId: senderUid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return { ...resultData, _freshCommit: true };
    });

    const isFresh = Boolean(result?._freshCommit);
    if (isFresh) {
      delete result._freshCommit;
      const [senderUserSnap, creatorUserSnap] = await Promise.all([
        db.collection('users').doc(senderUid).get().catch(() => null),
        db.collection('users').doc(result.receiverId).get().catch(() => null),
      ]);
      const senderProfile = senderUserSnap?.exists ? senderUserSnap.data() : {};
      const creatorProfile = creatorUserSnap?.exists ? creatorUserSnap.data() : {};
      const senderName = senderProfile.displayName || senderProfile.username || `user ${String(senderUid).slice(0, 6)}`;
      const giftNotifEnabled = creatorProfile?.settings?.vibes?.giftNotifications !== false;
      const blocked = await isVibePairBlockedOrRestricted(senderUid, result.receiverId).catch(() => false);

      if (giftNotifEnabled && !blocked) {
        enqueuePush(result.receiverId, {
          title: 'Vibe gift received',
          body: `${senderName} sent a ${giftType} gift (${giftValue} coins)`,
          type: 'gift_received',
          data: { from: senderUid, vibeId, storyId: vibeId, giftType, actionUrl: `/stories?vibeId=${vibeId}` },
        }).catch((e) => logger.warn('Vibe gift push failed', { error: e.message }));

        await writeNotification(result.receiverId, {
          type: 'gift_received',
          title: 'Vibe gift received',
          message: `${senderName} sent a ${giftType} gift (${giftValue} coins) on your Vibe.`,
          senderId: senderUid,
          senderName,
          actionUrl: '/stories',
          metadata: {
            vibeId,
            storyId: vibeId,
            giftType,
            cost: giftValue,
            actionUrl: `/stories?vibeId=${vibeId}`,
          },
        }).catch((err) => logger.warn('Vibe gift notification failed', { error: err.message }));
      }
    }

    logEvent('vibe_gift_sent', { sender: senderUid, receiver: result.receiverId, vibeId, giftType, value: giftValue });
    await awardXpSafe(senderUid, 'gift_sent', { source: result.giftTxId });
    if (result?.receiverId && result.receiverId !== senderUid) {
      await awardXpSafe(result.receiverId, 'gift_received', { source: result.giftTxId });
    }
    try {
      const { evaluateAchievementsForUser } = require('./levelSystem');
      await evaluateAchievementsForUser(senderUid);
    } catch (_) {
      /* achievement evaluation is best-effort post-gift */
    }
    return result;
  } catch (err) { throw handleError(err); }
});

// Creator-only commercial surfaces (payout onboarding, affiliate links, promo
// codes) are not available to every signed-in account. The client gate is a
// convenience; this server check is the authorization boundary. Standing is
// the same decision as `resolveCreatorFlag` on the client: explicit flag,
// approved status, a non-standard tier, or the canonical creator level gate.
function hasCreatorStanding(userData) {
  if (!userData) return false;
  const caps = getCreatorCapabilities(userData);
  const level = Number(userData.level);
  return Boolean(caps.isCreator) || (Number.isFinite(level) && level >= LEVEL_GATES.creatorProfile);
}

async function assertCreatorStanding(uid) {
  const snap = await admin.firestore().collection('users').doc(uid).get();
  if (!snap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
  if (!hasCreatorStanding(snap.data())) {
    throw new functions.https.HttpsError('failed-precondition', 'Creator standing is required for this feature.');
  }
}

// ----------------------------------------------------------------------
// 17. Affiliate Links & Promo Codes — tracked creator commercial attribution
// ----------------------------------------------------------------------
exports.createAffiliateLink = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'createAffiliateLink', 20, 60000);
    await assertCreatorStanding(uid);

    const { postId = null, label = '', destinationUrl, commissionRatePct = 10 } = data || {};
    if (typeof destinationUrl !== 'string' || !/^https?:\/\//i.test(destinationUrl.trim())) {
      throw new functions.https.HttpsError('invalid-argument', 'Valid http(s) destinationUrl is required.');
    }

    const ref = admin.firestore().collection('affiliate_links').doc();
    await ref.set({
      creatorId: uid,
      postId: postId ? String(postId).slice(0, 128) : null,
      label: String(label || 'Featured product').trim().slice(0, 160),
      destinationUrl: destinationUrl.trim().slice(0, 1000),
      commissionRatePct: Math.max(0, Math.min(Number(commissionRatePct) || 10, 80)),
      clicks: 0,
      conversions: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { success: true, linkId: ref.id };
  } catch (err) { throw handleError(err); }
});

exports.createPromoCode = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'createPromoCode', 20, 60000);
    await assertCreatorStanding(uid);

    const { code, discountText = '', expiresAt = null } = data || {};
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 48);
    if (!cleanCode) {
      throw new functions.https.HttpsError('invalid-argument', 'Valid promo code is required.');
    }

    const ref = admin.firestore().collection('promo_codes').doc();
    await ref.set({
      creatorId: uid,
      code: cleanCode,
      discountText: String(discountText || '').trim().slice(0, 120),
      expiresAt: expiresAt ? String(expiresAt).slice(0, 40) : null,
      redemptions: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return { success: true, promoId: ref.id, code: cleanCode };
  } catch (err) { throw handleError(err); }
});

exports.listCreatorAffiliateAssets = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'listCreatorAffiliateAssets', 60, 60000);

    const [linksSnap, codesSnap] = await Promise.all([
      admin.firestore().collection('affiliate_links').where('creatorId', '==', uid).orderBy('createdAt', 'desc').limit(30).get(),
      admin.firestore().collection('promo_codes').where('creatorId', '==', uid).orderBy('createdAt', 'desc').limit(30).get(),
    ]);

    return {
      success: true,
      affiliateLinks: linksSnap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate ? d.data().createdAt.toDate().toISOString() : null })),
      promoCodes: codesSnap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toDate ? d.data().createdAt.toDate().toISOString() : null })),
    };
  } catch (err) { throw handleError(err); }
});

exports.trackAffiliateConversion = functions.https.onCall(async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'trackAffiliateConversion', 60, 60000);

    const { linkId, eventType = 'click' } = data || {};
    if (!linkId || !['click', 'conversion'].includes(eventType)) {
      throw new functions.https.HttpsError('invalid-argument', 'Valid linkId and eventType required.');
    }

    const linkRef = admin.firestore().collection('affiliate_links').doc(linkId);
    const snap = await linkRef.get();
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Affiliate link not found.');

    await linkRef.update({
      [eventType === 'conversion' ? 'conversions' : 'clicks']: admin.firestore.FieldValue.increment(1),
    });

    return { success: true, linkId, eventType };
  } catch (err) { throw handleError(err); }
});

// Shared internals exposed to sibling modules (admin.js) so the money-path
// helpers exist exactly once: the single configured Stripe client and the
// double-entry ledger writer. Not deployed as callables.
module.exports.getMonetizationStripe = () => getStripe();
module.exports.createLedgerEntry = createLedgerEntry;
