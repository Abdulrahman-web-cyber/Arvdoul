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
const { assertGiftPolicyAllowed } = require('./giftPolicy');
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { logger } = require('./logger');
const Stripe = require('stripe');
const { v4: uuidv4 } = require('uuid');
const { enqueuePush } = require('./pushQueue');
const { getUserIdFromContext, getUserEmail, getRuntimeConfig, checkIsAdmin } = require('./auth');
const { settleWithdrawal, reverseFailedPayout } = require('./withdrawalSettlement');
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');
const { writeNotification } = require('./notificationWriter');
const { readMutualBlockIds } = require('./graphHelpers');
const { createPostAccess } = require('./postAccess');
const { incrementShardedCounter } = require('./analytics');
const {
  settlePurchasedGift,
  spendPurchasedCoins,
  creditCreatorEarnings,
  reverseCreatorPayoutTransfer,
} = require('./creatorFinance');
const { isFlagEnabled } = require('./featureFlags');
const { validatePayoutJurisdiction } = require('./jurisdictionCatalog.cjs');

// ----------------------------------------------------------------------
// CONSTANTS & ENVIRONMENT CONFIG
// ----------------------------------------------------------------------
const {
  BOOST_DAILY_RATE_COINS,
  SUBSCRIPTION_GRACE_PERIOD_MS,
  MAX_COIN_OPERATION: MAX_COIN_OPERATION_DEFAULT,
  resolveSubscriptionEntitlement,
} = require('./levelConfig.cjs');
const MAX_COIN_OPERATION = Number(getRuntimeConfig('MAX_COIN_OPERATION', 'monetization.max_coin_operation', MAX_COIN_OPERATION_DEFAULT)) || MAX_COIN_OPERATION_DEFAULT;
const SUSPICIOUS_NEW_ACCOUNT_HOURS = 24;
const GIFT_SELF_SEND_FLAG = true;
// Per-day coin price of a paid post promotion. Canonical value lives in
// `levelConfig.cjs` (shared with the client preview); the config override stays
// available for an operator to change the rate without a code deploy.
const BOOST_DAILY_RATE = Number(getRuntimeConfig('BOOST_DAILY_RATE', 'app.boost_daily_rate')) ||
  BOOST_DAILY_RATE_COINS;


// ----------------------------------------------------------------------
// HELPERS
// ----------------------------------------------------------------------
const generateIdempotencyKey = (providedKey) => {
  if (typeof providedKey !== 'string' || !providedKey.trim()) return uuidv4();
  const cleaned = providedKey.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || uuidv4();
};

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

/**
 * Mirror the Stripe-backed entitlement onto the public user projection.
 *
 * `subscriptions/{uid}` is owner-readable but the rest of the app (premium
 * badge, upload tier) hydrates `users/{uid}` in batches. The mirror is written
 * only here; `firestore.rules` treats these fields as server-authoritative so a
 * client cannot mint a plan.
 */
async function syncUserSubscriptionEntitlement(uid, subData) {
  if (!uid) return;
  const entitlement = resolveSubscriptionEntitlement(subData || {}, Date.now());
  const activeTier = entitlement.active ? (entitlement.tier || null) : null;
  const status = String(subData?.status || (activeTier ? 'active' : 'inactive')).toLowerCase();
  const payload = {
    isPremium: Boolean(activeTier),
    subscriptionTier: activeTier,
    subscriptionStatus: status,
    subscription: activeTier ? {
      tier: activeTier,
      status,
      cancelAtPeriodEnd: Boolean(subData?.cancelAtPeriodEnd),
      currentPeriodEnd: subData?.currentPeriodEnd || null,
      gracePeriodEndsAt: subData?.gracePeriodEndsAt || null,
      lastPaymentFailedAt: subData?.lastPaymentFailedAt || null,
    } : null,
    subscriptionUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  try {
    await admin.firestore().collection('users').doc(uid).update(payload);
  } catch (err) {
    // The subscription itself is already settled; a missing/blocked profile
    // mirror must not turn a successful payment into a failed callable.
    logger.warn('Subscription entitlement mirror failed', { uid, error: err?.message });
  }
}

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
  STRIPE_DISPUTE_FEE_CENTS,
  computeCashEconomics,
  computeAllocationEligibleNetMinor,
} = require('./levelConfig.cjs');
const { awardXpSafe } = require('./xpAward');

// ----------------------------------------------------------------------
// FRAUD PROTECTION – daily velocity, new account, interaction pairs
// ----------------------------------------------------------------------
const getTodayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
};

// A retried request with the same idempotency key must not consume the daily
// budget a second time. Returns the stored result when the key was processed.
const existingIdempotentResult = async (ledgerRef, userId, expectedFunction = null) => {
  const snap = await ledgerRef.get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (data.userId !== userId) {
    throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
  }
  // Idempotency keys share one collection. Without a function binding a key
  // issued by one money path could replay another path's result (e.g. a
  // purchase result returned by a tip transfer), bypassing the debit.
  if (data.function && expectedFunction && data.function !== expectedFunction) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'This idempotency key was already used for a different operation.'
    );
  }
  return { result: data.result, data };
};

const assertIdempotencyScope = (data, expectedFunction) => {
  if (data?.function && data.function !== expectedFunction) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'This idempotency key was already used for a different operation.'
    );
  }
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
    const priorTotal = Math.max(0, Number(data.totalAmount) || 0);
    const priorCount = Math.max(0, Math.round(Number(data.count) || 0));
    const priorLastTs = Number(data.lastTs) || 0;
    const oneHourAgo = Date.now() - 60 * 60 * 1000;
    if (priorLastTs < oneHourAgo) {
      t.set(docRef, {
        totalAmount: amount,
        count: 1,
        lastTs: Date.now(),
        firstTs: Date.now(),
        expireAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
      }, { merge: true });
      return null;
    }
    const newTotal = priorTotal + amount;
    const newCount = priorCount + 1;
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


exports.addCoins = functions.https.onCall(callableOptions(), async (data, context) => {
  // Free coin faucets are retired. Coins are purchased spending credits only;
  // XP, levels, achievements and cosmetics remain progression rewards.
  getUserIdFromContext(context);
  throw new functions.https.HttpsError(
    'failed-precondition',
    'Free coin rewards are disabled. Coins are available only through a verified purchase.'
  );
});

// ----------------------------------------------------------------------
// 2. spendCoins (debit) – respects lockedCoins; ledger: debit user, credit system
// ----------------------------------------------------------------------
exports.spendCoins = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { amount, reason, metadata = {}, idempotencyKey } = data;
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be an integer between 1 and ${MAX_COIN_OPERATION}.`);
    }
    await checkRateLimit(uid, 'spendCoins', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'spendCoins');
        const prior = ledgerSnap.data();
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return prior.result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const spend = await spendPurchasedCoins(t, {
        uid,
        coinUnits: amount,
        sourceType: reason || 'platform_purchase',
        sourceId: ledgerRef.id,
        idempotencyKey: key,
        metadata,
      });
      t.set(admin.firestore().collection('platform_revenue').doc(`redemption_${key}`), {
        type: 'coin_redemption',
        accountingCategory: 'recognized_deferred_revenue',
        userId: uid,
        reason: reason || 'platform_purchase',
        coinUnits: amount,
        grossValueMinor: spend.valueMinor,
        currency: spend.currency,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });

      const resultData = {
        success: true,
        newBalance: spend.newBalance,
        transactionId: spend.transactionId,
        valueMinor: spend.valueMinor,
        currency: spend.currency,
      };
      t.set(ledgerRef, {
        function: 'spendCoins',
        userId: uid,
        result: resultData,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      return resultData;
    });

    logEvent('spend_coins_success', { uid, amount, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 3. transferCoins – double‑entry: debit sender, credit receiver
// ----------------------------------------------------------------------
exports.transferCoins = functions.https.onCall(callableOptions(), async (data, context) => {
  // Coins are account-bound and non-transferable. Creator payments use the
  // cash-denominated gift/tip and payout paths, never a user-to-user wallet
  // transfer.
  getUserIdFromContext(context);
  throw new functions.https.HttpsError(
    'failed-precondition',
    'Coin transfers are disabled. Send a gift/tip to support a creator.'
  );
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

function isPostGiftable(post) {
  if (!post || post.isDeleted === true) return false;
  if (post.status && post.status !== 'published') return false;
  if (post.moderationStatus === 'rejected' || post.moderationStatus === 'removed') return false;
  if (post.enableGifts === false) return false;
  if (post.engagementControls?.enableGifts === false) return false;
  if (post.creatorPrograms?.enableGiftsForPost === false) return false;
  return true;
}

exports.sendGift = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
      throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
    }
    const { postId, giftType, idempotencyKey } = data;
    if (!postId || !giftType) throw new functions.https.HttpsError('invalid-argument', 'postId and giftType required.');

    // Price comes only from the shared `GIFT_VALUES` table. A runtime
    // `APP_GIFT_TYPES` override let post/chat gifts charge a different price
    // than live gifts and than the catalog every client renders.
    const giftValue = DEFAULT_GIFT_TYPES[giftType];
    if (!Number.isInteger(giftValue) || giftValue <= 0 || giftValue > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }

    await checkRateLimit(senderUid, 'sendGift', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, senderUid, 'sendGift');
    if (prior) return prior.result;
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    // Pre-read post author for fraud checks outside the atomic coin transaction.
    const postPreSnap = await admin.firestore().collection('posts').doc(postId).get();
    if (postPreSnap.exists) {
      if (!isPostGiftable(postPreSnap.data())) {
        throw new functions.https.HttpsError('failed-precondition', 'This post is not available for gifts.');
      }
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
        assertIdempotencyScope(ledgerSnap.data(), 'sendGift');
        if (ledgerSnap.data().userId !== senderUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const senderRef = admin.firestore().collection('users').doc(senderUid);
      const senderSnap = await t.get(senderRef);
      if (!senderSnap.exists) throw new functions.https.HttpsError('not-found', 'Sender not found.');

      const postRef = admin.firestore().collection('posts').doc(postId);
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post not found.');
      // Posts denormalise the author as `authorId` (firestoreService postDoc and
      // the communities writer). Reading `userId` returned undefined, so every
      // gift failed with 'Post has no author'.
      const postData = postSnap.data();
      if (!isPostGiftable(postData)) {
        throw new functions.https.HttpsError('failed-precondition', 'This post is not available for gifts.');
      }
      const authorUid = postData.authorId || postData.userId;
      if (!authorUid) throw new functions.https.HttpsError('internal', 'Post has no author.');
      // A gift is a read of the post: private, followers-only, friends-only,
      // community and blocked posts must not be giftable by id alone.
      await createPostAccess({ db: admin.firestore() }).assertVisible(t, postData, senderUid);
      await assertGiftPolicyAllowed(authorUid, senderUid, { transaction: t });

      // `gifts`/`giftValue` are sharded post counters (the same source every
      // post reader overlays). Do not also write the numeric `stats` fields: a
      // second writer is what let the scheduled mirror reset them to 0.
      await incrementShardedCounter(`posts/${postId}`, 'gifts', 1, t);
      await incrementShardedCounter(`posts/${postId}`, 'giftValue', giftValue, t);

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

      // The settlement runs inside this transaction: it consumes only verified
      // purchased-coin allocations and credits the creator's cash-denominated
      // pending earnings. No recipient coin balance is created.
      const settlement = await settlePurchasedGift(t, {
        senderUid,
        recipientUid: authorUid,
        coinUnits: giftValue,
        sourceType: 'post_gift',
        sourceId: giftTxRef.id,
        idempotencyKey: key,
        metadata: { postId, giftType },
      });

      t.set(giftTxRef, {
        senderId: senderUid, receiverId: authorUid, postId, giftType,
        value: giftValue,
        coinUnits: giftValue,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        // Never invent an 80% split in the receipt. If the settlement did not
        // carry a rate, omit the field instead of recording a rate that may not
        // match the amounts actually credited.
        ...(settlement.creatorShareRate != null ? { creatorShareRate: settlement.creatorShareRate } : {}),
        ...(settlement.rateVersion != null ? { rateVersion: settlement.rateVersion } : {}),
        financialStatus: 'settled',
        createdAt: nowGiftTS,
        idempotencyKey: key,
        expireAt: giftExpireAt,
      });

      const resultData = {
        success: true,
        newBalance: settlement.newBalance,
        giftTxId: giftTxRef.id,
        receiverId: authorUid,
        creatorEarningsMinor: settlement.creatorShareMinor,
        currency: settlement.currency,
      };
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
        id: `gift_post_${result.giftTxId}_${result.receiverId}`,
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
exports.sendMessageGift = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
      throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
    }
    const { conversationId, recipientId, giftType, idempotencyKey, note = '' } = data || {};
    if (!conversationId || !recipientId || !giftType) {
      throw new functions.https.HttpsError('invalid-argument', 'conversationId, recipientId, and giftType are required.');
    }
    if (senderUid === recipientId) {
      throw new functions.https.HttpsError('invalid-argument', 'You cannot send a chat gift to yourself.');
    }

    const giftValue = DEFAULT_GIFT_TYPES[giftType];
    if (!Number.isInteger(giftValue) || giftValue <= 0 || giftValue > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }

    await checkRateLimit(senderUid, 'sendMessageGift', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, senderUid, 'sendMessageGift');
    if (prior) return prior.result;
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    // The shared gift policy (called below inside the transaction) owns the
    // mutual block gate; a duplicate canonical-id read here missed legacy rows.
    await checkMutualTransfer(senderUid, recipientId, giftValue);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'sendMessageGift');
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

      const senderName = senderSnap.data()?.displayName || senderSnap.data()?.username
        || `user ${String(senderUid).slice(0, 6)}`;
      const recipientName = recipientSnap.data()?.displayName || recipientSnap.data()?.username
        || `user ${String(recipientId).slice(0, 6)}`;
      const cleanedNote = typeof note === 'string' ? note.trim().slice(0, 140) : '';

      const giftTxRef = admin.firestore().collection('gift_transactions').doc();
      const nowTS = admin.firestore.FieldValue.serverTimestamp();
      const expireAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

      const settlement = await settlePurchasedGift(t, {
        senderUid,
        recipientUid: recipientId,
        coinUnits: giftValue,
        sourceType: 'chat_gift',
        sourceId: giftTxRef.id,
        idempotencyKey: key,
        metadata: { conversationId, giftType },
      });

      t.set(giftTxRef, {
        senderId: senderUid,
        receiverId: recipientId,
        conversationId,
        giftType,
        value: giftValue,
        coinUnits: giftValue,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        creatorShareRate: settlement.creatorShareRate,
        rateVersion: settlement.rateVersion,
        financialStatus: 'settled',
        note: cleanedNote,
        createdAt: nowTS,
        idempotencyKey: key,
        expireAt,
      });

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
        newBalance: settlement.newBalance,
        giftTxId: giftTxRef.id,
        messageId: msgRef.id,
        receiverId: recipientId,
        senderName,
        creatorEarningsMinor: settlement.creatorShareMinor,
        currency: settlement.currency,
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
          id: `gift_chat_${result.giftTxId}_${recipientId}`,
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
            senderId: senderUid,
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
exports.boostPost = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { postId, days, idempotencyKey } = data;
    if (!postId || !Number.isInteger(days) || days <= 0 || days > 30) {
      throw new functions.https.HttpsError('invalid-argument', 'postId and days (1‑30) required.');
    }

    const campaignDeliveryEnabled = await isFlagEnabled('ads.campaign_delivery');
    if (!campaignDeliveryEnabled) {
      throw new functions.https.HttpsError('failed-precondition', 'Post promotion is temporarily paused.');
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
        assertIdempotencyScope(ledgerSnap.data(), 'boostPost');
        const prior = ledgerSnap.data();
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        if ((prior.postId && prior.postId !== postId) || (prior.days && Number(prior.days) !== days)) {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'This idempotency key was already used for a different boost.'
          );
        }
        return prior.result;
      }

      const userRef = admin.firestore().collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');

      const postRef = admin.firestore().collection('posts').doc(postId);
      const postSnap = await t.get(postRef);
      if (!postSnap.exists) throw new functions.https.HttpsError('not-found', 'Post does not exist.');
      // Posts store the author as `authorId`; `userId` is undefined, so this
      // ownership check rejected the real owner ("Only the post owner can
      // boost") and boosting could never succeed.
      const boostPostData = postSnap.data();
      const postAuthorId = boostPostData.authorId || boostPostData.userId;
      if (postAuthorId !== uid) throw new functions.https.HttpsError('permission-denied', 'Only the post owner can boost.');
      if (boostPostData.isDeleted === true || boostPostData.status === 'deleted') {
        throw new functions.https.HttpsError('failed-precondition', 'Deleted posts cannot be boosted.');
      }
      if (boostPostData.status && boostPostData.status !== 'published') {
        throw new functions.https.HttpsError('failed-precondition', 'Only published posts can be boosted.');
      }
      // The feed rail only serves `authorIsPrivate === false`; a legacy post
      // missing the field must fail closed rather than charge for undeliverable
      // impressions.
      if (boostPostData.authorIsPrivate !== false) {
        throw new functions.https.HttpsError('failed-precondition', 'Posts from private accounts cannot be promoted.');
      }
      // The boosted-post rail only serves public posts; charging for a
      // followers-only promotion would take coins for an impression that can
      // never be delivered.
      if ((boostPostData.visibility || 'public') !== 'public') {
        throw new functions.https.HttpsError('failed-precondition', 'Only public posts can be boosted.');
      }
      // Only an *active* boost blocks a new one; an expired promotion must be
      // re-purchasable (the old check blocked the post forever).
      const storedBoostExpiry = boostPostData.boostData?.boostExpiresAt;
      const priorExpiresAt = typeof storedBoostExpiry === 'number'
        ? storedBoostExpiry
        : (storedBoostExpiry?.toMillis?.() ?? 0);
      const boostStillActive = boostPostData.boostData?.isBoosted === true &&
        (!priorExpiresAt || priorExpiresAt > Date.now());
      if (boostStillActive) throw new functions.https.HttpsError('failed-precondition', 'Post is already boosted.');

      const spend = await spendPurchasedCoins(t, {
        uid,
        coinUnits: totalCost,
        sourceType: 'post_boost',
        sourceId: ledgerRef.id,
        idempotencyKey: key,
        metadata: { postId, days },
      });
      const newBalance = spend.newBalance;

      const boostServingCostCents = spend.valueMinor > 0
        ? Math.max(1, Math.ceil(spend.valueMinor * 0.1))
        : 0;
      t.set(admin.firestore().collection('platform_revenue').doc(`boost_${spend.transactionId}`), {
        type: 'post_boost',
        accountingCategory: 'coin_redemption_service',
        userId: uid,
        postId,
        days,
        grossCoins: totalCost,
        grossValueMinor: spend.valueMinor,
        servingCostCents: boostServingCostCents,
        netProfitCents: spend.valueMinor - boostServingCostCents,
        currency: spend.currency,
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
        postId,
        days,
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
exports.requestWithdrawal = functions.https.onCall(callableOptions(), async (data, context) => {
  // The coin-era withdrawal route is retired. Creator payouts draw only from
  // cash-denominated available earnings (requestCreatorPayout).
  getUserIdFromContext(context);
  throw new functions.https.HttpsError(
    'failed-precondition',
    'Coin withdrawals are disabled. Creator payouts are requested from your cash earnings balance.'
  );
});

// ----------------------------------------------------------------------
// 6b. Creator cash payouts live in functions/creatorFinance.js.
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
exports.recordAdImpression = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'recordAdImpression', 60, 60000);
    const { adId, placement } = data || {};
    if (typeof adId !== 'string' || !adId.trim() || typeof placement !== 'string' || !placement.trim()) {
      throw new functions.https.HttpsError('invalid-argument', 'adId and placement required.');
    }
    const cleanAdId = adId.trim().slice(0, 128);
    const cleanPlacement = placement.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);

    const db = admin.firestore();
    const [adSnap, campaignSnap, storySnap] = await Promise.all([
      db.collection('ads').doc(cleanAdId).get(),
      db.collection('ad_campaigns').doc(cleanAdId).get(),
      db.collection('stories').doc(cleanAdId).get(),
    ]);

    let ownerId = null;
    if (campaignSnap.exists) {
      const c = campaignSnap.data() || {};
      if (c.status !== 'active' && c.reviewStatus !== 'approved') {
        throw new functions.https.HttpsError('failed-precondition', 'Ad campaign is not active.');
      }
      ownerId = c.advertiserId || c.userId || null;
    } else if (adSnap.exists) {
      const a = adSnap.data() || {};
      if (a.isDeleted === true || a.status === 'ended' || a.status === 'rejected') {
        throw new functions.https.HttpsError('failed-precondition', 'Ad is not active.');
      }
      ownerId = a.advertiserId || a.ownerId || a.userId || null;
    } else if (storySnap.exists && storySnap.data()?.isSponsored === true) {
      ownerId = storySnap.data()?.userId || storySnap.data()?.authorId || null;
    } else {
      throw new functions.https.HttpsError('not-found', 'Ad creative not found.');
    }

    if (ownerId && ownerId === uid) {
      return { success: true, deduplicated: true, skippedSelfImpression: true };
    }

    const dateKey = new Date().toISOString().slice(0, 10);
    const safeAdSlug = cleanAdId.replace(/[^A-Za-z0-9_-]/g, '_');
    const dedupeId = `${uid}_${safeAdSlug}_${cleanPlacement}_${dateKey}`.slice(0, 180);
    const impRef = db.collection('ad_impressions').doc(dedupeId);
    const shardId = Math.floor(Math.random() * 10);
    const shardRef = db.collection('ad_stats').doc(cleanAdId).collection('shards').doc(String(shardId));

    const recorded = await createFirestoreTransaction(async (t) => {
      const existing = await t.get(impRef);
      if (existing.exists) return false;
      t.set(impRef, {
        adId: cleanAdId,
        userId: uid,
        placement: cleanPlacement,
        dateKey,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
      t.set(shardRef, { impressions: admin.firestore.FieldValue.increment(1) }, { merge: true });
      return true;
    });

    if (recorded) {
      logEvent('ad_impression', { adId: cleanAdId, userId: uid, placement: cleanPlacement });
    }
    return { success: true, deduplicated: !recorded };
  } catch (err) { throw handleError(err); }
});

// ----------------------------------------------------------------------
// 8b. reportAd — a user flags a creative as misleading/offensive
//
//  Ads are server-written, so an ad report is stored server-side too. The
//  document shape matches the other report queues (status/reporterId/reason)
//  so the admin moderation queue can read it with no special casing.
// ----------------------------------------------------------------------
exports.reportAd = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  const { adId, reason = '', details = '' } = data || {};
  if (!adId) throw new functions.https.HttpsError('invalid-argument', 'adId is required.');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(adId))) {
    throw new functions.https.HttpsError('invalid-argument', 'adId is invalid.');
  }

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
exports.getSponsoredSearchResult = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'getSponsoredSearchResult', 30, 60000);
    if (!(await isFlagEnabled('search.sponsored_ads'))) {
      return { sponsoredResult: null };
    }
    const { query } = data || {};
    if (!query || typeof query !== 'string') throw new functions.https.HttpsError('invalid-argument', 'query must be a string.');

    const [userResult, adsSnapshot, blockedAdvertisers] = await Promise.all([
      admin.firestore().collection('users').doc(uid).get().catch((err) => {
        functions.logger.warn('Ad targeting profile read failed; using defaults', { uid, error: err.message });
        return null;
      }),
      admin.firestore().collection('ads')
        .where('placements', 'array-contains', 'search')
        .where('active', '==', true)
        .orderBy('priority', 'desc')
        .limit(20)
        .get(),
      // A single 500-row page stopped hiding after the 500th block. The helper
      // pages both directions to exhaustion.
      readMutualBlockIds(uid).catch(() => new Set()),
    ]);
    const userProfile = userResult?.exists ? userResult.data() : {};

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
      if (ad.advertiserId && blockedAdvertisers.has(ad.advertiserId)) return;
      if (Number(ad.budgetCents || 0) > 0 && Number(ad.spentCents || 0) >= Number(ad.budgetCents)) return;
      if (Number(ad.dailyBudgetCents || 0) > 0 && Number(ad.dailySpentCents || 0) >= Number(ad.dailyBudgetCents)) return;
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

async function resolveReversalUserId(db, { customerId = null, paymentIntentId = null, invoiceId = null, metadata = {} } = {}) {
  let userId = metadata?.userId || null;
  if (!userId && customerId) {
    const custSnap = await db.collection('users_private').where('stripeCustomerId', '==', customerId).limit(1).get();
    if (!custSnap.empty) userId = custSnap.docs[0].id;
  }
  if (!userId && paymentIntentId) {
    try {
      const orderSnap = await db.collection('payment_orders')
        .where('providerPaymentId', '==', paymentIntentId).limit(1).get();
      if (!orderSnap.empty) {
        const order = orderSnap.docs[0].data() || {};
        userId = order.userId || order.uid || order.firebaseUid || null;
      }
      if (!userId) {
        const allocSnap = await db.collection('coin_allocations')
          .where('providerPaymentId', '==', paymentIntentId).limit(1).get();
        if (!allocSnap.empty) userId = allocSnap.docs[0].data()?.uid || null;
      }
    } catch (resolveUserErr) {
      logger.warn('Could not resolve reversal owner by payment intent', { paymentIntentId, error: resolveUserErr?.message });
    }
  }
  // Subscription invoices create no payment_orders row and the renewal lot has
  // providerPaymentId: null. Resolve the subscriber from the invoice itself.
  if (!userId && invoiceId) {
    try {
      const subSnap = await db.collection('subscriptions')
        .where('latestInvoice', '==', invoiceId).limit(1).get();
      if (!subSnap.empty) userId = subSnap.docs[0].id;
    } catch (subErr) {
      logger.warn('Could not resolve reversal owner by subscription invoice', { invoiceId, error: subErr?.message });
    }
  }
  return userId;
}

async function _applyStripeReversal({
  db,
  eventType,
  objectId,
  customerId = null,
  paymentIntentId = null,
  invoiceId = null,
  refundAmountCents = 0,
  currency = 'usd',
  reason = '',
  metadata = {},
  isDispute = false,
}) {
  const reversalCents = Math.max(0, Math.round(Number(refundAmountCents) || 0));
  if (!objectId || reversalCents <= 0) return;
  const reversalCurrency = /^[a-z]{3}$/.test(String(currency || '').trim().toLowerCase())
    ? String(currency).trim().toLowerCase()
    : 'usd';

  // A Stripe Dispute has no `customer` or PaymentIntent metadata. Resolve the
  // owner from the server-written order/allocations, then from a subscription
  // invoice, instead of assuming the object carries metadata it does not have.
  const userId = await resolveReversalUserId(db, { customerId, paymentIntentId, invoiceId, metadata });

  // Resolve the exact purchased-coin lot behind this charge. The legacy
  // `usdCentsToCoins` display rate (200 coins/$1) is not the purchase rate
  // (~100 coins/$1), so converting a refund at that rate claws back roughly
  // twice the coins the buyer received. A refund must reverse the lot it paid
  // for, never a fabricated conversion.
  let clawbackCoinsRequested = 0;
  let allocationResolved = false;
  let allocationRefToVoid = null;
  let adDepositRef = null;
  let adDepositAdvertiserId = null;
  try {
    if (paymentIntentId) {
      const orderSnap = await db.collection('payment_orders')
        .where('providerPaymentId', '==', paymentIntentId).limit(1).get();
      if (!orderSnap.empty) {
        const order = orderSnap.docs[0].data();
        let allocSnap = await db.collection('coin_allocations')
          .where('providerPaymentId', '==', paymentIntentId).limit(1).get();
        if (allocSnap.empty) {
          allocSnap = await db.collection('coin_allocations')
            .where('paymentIntentId', '==', paymentIntentId).limit(1).get();
        }
        if (!allocSnap.empty) {
          const alloc = allocSnap.docs[0].data();
          const originalCoins = Math.max(0, Math.round(Number(alloc.originalCoins) || 0));
          const paidMinor = Math.max(0, Math.round(Number(order.amountMinor) || 0));
          clawbackCoinsRequested = paidMinor > 0
            ? Math.min(originalCoins, Math.round((originalCoins * reversalCents) / paidMinor))
            : originalCoins;
          allocationResolved = true;
          allocationRefToVoid = allocSnap.docs[0].ref;
        }
      }
    }
    if (!allocationResolved && invoiceId) {
      const allocSnap = await db.collection('coin_allocations').doc(`alloc_sub_invoice_${invoiceId}`).get();
      if (allocSnap.exists) {
        const alloc = allocSnap.data();
        const originalCoins = Math.max(0, Math.round(Number(alloc.originalCoins) || 0));
        const paidMinor = Math.max(0, Math.round(Number(alloc.grossPurchaseMinor) || 0));
        clawbackCoinsRequested = paidMinor > 0
          ? Math.min(originalCoins, Math.round((originalCoins * reversalCents) / paidMinor))
          : originalCoins;
        allocationResolved = true;
        allocationRefToVoid = allocSnap.ref;
      }
    }
    // An ad-account deposit has no coin allocation, but a refund/chargeback
    // must still remove the unspent ad credit or the advertiser keeps both the
    // cash and the balance.
    if (!allocationResolved && paymentIntentId) {
      const adSnap = await db.collection('ad_billing_ledger')
        .where('stripePaymentIntentId', '==', paymentIntentId).limit(5).get();
      const deposit = adSnap.docs.find((d) => d.data().type === 'deposit');
      if (deposit) {
        adDepositRef = deposit.ref;
        adDepositAdvertiserId = deposit.data().advertiserId || null;
        allocationResolved = true;
      }
    }
  } catch (resolveErr) {
    logger.warn('Could not resolve funding source for reversal', {
      eventType, objectId, error: resolveErr?.message,
    });
  }

  const revRef = db.collection('platform_revenue').doc(`reversal_${eventType}_${objectId}`);

  await createFirestoreTransaction(async (t) => {
    const revSnap = await t.get(revRef);
    if (revSnap.exists) return;
    // Read the lot before any write so a refunded purchase can no longer back
    // a future gift with cash the buyer already got back.
    const allocTxSnap = allocationRefToVoid ? await t.get(allocationRefToVoid) : null;
    const adAccountRef = adDepositRef && adDepositAdvertiserId
      ? db.collection('ad_accounts').doc(adDepositAdvertiserId)
      : null;
    const adAccountSnap = adAccountRef ? await t.get(adAccountRef) : null;

    let coinsClawedBack = 0;
    let unrecoveredCoins = clawbackCoinsRequested;
    let allocationCoinsVoided = 0;
    let allocationValueVoided = 0;
    let adDepositReversedCents = 0;
    let unrecoveredAdCents = 0;

    if (userId) {
      const { coins: currentCoins, lockedCoins } = await readCoinBalance(t, userId, { fallbackToPublic: true });
      const available = Math.max(0, currentCoins - Math.max(0, lockedCoins));
      const allocRemaining = allocTxSnap?.exists
        ? Math.max(0, Math.round(Number(allocTxSnap.data().remainingCoins) || 0))
        : null;
      // Claw back and void the SAME lot units. The old code debited up to the
      // whole wallet while voiding up to the refunded lot, so a refund after
      // FIFO spending could take unrelated coins and leave the lot overstated.
      const clawbackTarget = allocRemaining == null
        ? clawbackCoinsRequested
        : Math.min(clawbackCoinsRequested, allocRemaining);
      coinsClawedBack = Math.min(available, clawbackTarget);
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

      if (allocTxSnap?.exists) {
        const alloc = allocTxSnap.data();
        const remainingCoins = Math.max(0, Math.round(Number(alloc.remainingCoins) || 0));
        const remainingValueMinor = Math.max(0, Math.round(Number(alloc.remainingValueMinor) || 0));
        const voidCoins = Math.min(remainingCoins, coinsClawedBack);
        const voidValue = remainingCoins > 0
          ? Math.floor((remainingValueMinor * voidCoins) / remainingCoins)
          : 0;
        if (voidCoins > 0) {
          allocationCoinsVoided = voidCoins;
          allocationValueVoided = voidValue;
          t.update(allocationRefToVoid, {
            remainingCoins: remainingCoins - voidCoins,
            remainingValueMinor: Math.max(0, remainingValueMinor - voidValue),
            refundedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            version: admin.firestore.FieldValue.increment(1),
          });
        }
      }

      if (adAccountRef) {
        const currentAdBalance = adAccountSnap?.exists
          ? Math.max(0, Number(adAccountSnap.data()?.balanceCents) || 0)
          : 0;
        adDepositReversedCents = Math.min(currentAdBalance, reversalCents);
        unrecoveredAdCents = Math.max(0, reversalCents - adDepositReversedCents);
        if (adDepositReversedCents > 0) {
          t.update(adAccountRef, {
            balanceCents: currentAdBalance - adDepositReversedCents,
            refundedCents: admin.firestore.FieldValue.increment(adDepositReversedCents),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          });
          t.set(db.collection('ad_billing_ledger').doc(), {
            advertiserId: adDepositAdvertiserId,
            campaignId: null,
            type: 'refund_reversal',
            amountCents: -adDepositReversedCents,
            currency: reversalCurrency.toUpperCase(),
            balanceAfterCents: currentAdBalance - adDepositReversedCents,
            stripePaymentIntentId: paymentIntentId,
            reason: reason || eventType,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      }

      // If a subscription renewal or invoice was refunded or disputed, revoke the active subscription entitlement.
      if (invoiceId || metadata?.subscriptionId) {
        const subRef = db.collection('subscriptions').doc(userId);
        const subSnap = await t.get(subRef);
        if (subSnap.exists) {
          const sData = subSnap.data() || {};
          if (
            (invoiceId && sData.latestInvoice === invoiceId) ||
            (metadata?.subscriptionId && sData.stripeSubscriptionId === metadata.subscriptionId) ||
            isDispute
          ) {
            t.set(subRef, {
              status: 'canceled',
              canceledReason: isDispute ? 'charge_dispute' : 'invoice_refunded',
              endedAt: admin.firestore.FieldValue.serverTimestamp(),
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
            t.set(db.collection('users').doc(userId), {
              isPremium: false,
              subscriptionTier: null,
              subscriptionStatus: 'canceled',
              subscription: null,
              subscriptionUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
            }, { merge: true });
          }
        }
      }

      // A dispute, an unrecovered coin shortfall, or a refunded ad deposit
      // that was already spent blocks payouts until reviewed.
      const shouldHold = isDispute || unrecoveredCoins > 0 || unrecoveredAdCents > 0;
      if (shouldHold) {
        const holdSource = isDispute
          ? `dispute_${objectId}`
          : `reversal_${eventType}_${objectId}`;
        t.set(db.collection('users_private').doc(userId), {
          payoutHold: true,
          payoutHoldSources: admin.firestore.FieldValue.arrayUnion(holdSource),
          disputeHoldReason: reason || eventType,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      const disputeFeeCents = isDispute ? STRIPE_DISPUTE_FEE_CENTS : 0;
      if (shouldHold || !allocationResolved) {
        t.set(db.collection('admin_notifications').doc(`rev_${eventType}_${objectId}`), {
          type: isDispute
            ? 'stripe_dispute_alert'
            : (allocationResolved ? 'stripe_refund_shortfall' : 'stripe_refund_unresolved'),
          userId,
          objectId,
          paymentIntentId,
          invoiceId,
          reversalCents,
          disputeFeeCents,
          allocationResolved,
          clawbackCoinsRequested,
          coinsClawedBack,
          unrecoveredCoins,
          adDepositReversedCents,
          unrecoveredAdCents,
          payoutHoldApplied: shouldHold,
          reason: reason || eventType,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      }
    }

    const disputeFeeCents = isDispute ? STRIPE_DISPUTE_FEE_CENTS : 0;
    t.set(revRef, {
      type: isDispute ? 'charge_dispute' : 'charge_reversal',
      accountingCategory: 'reversal',
      eventType,
      objectId,
      userId: userId || null,
      customerId: customerId || null,
      paymentIntentId: paymentIntentId || null,
      grossCents: -reversalCents,
      disputeFeeCents,
      netProfitCents: -(reversalCents + disputeFeeCents),
      allocationResolved,
      clawbackCoinsRequested,
      coinsClawedBack,
      unrecoveredCoins,
      adDepositReversedCents,
      unrecoveredAdCents,
      advertiserId: adDepositAdvertiserId,
      allocationId: allocationRefToVoid?.id || null,
      allocationCoinsVoided,
      allocationValueVoided,
      currency: reversalCurrency,
      reason: reason || eventType,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
}

async function restoreDisputeClawback(dispute) {
  const db = admin.firestore();
  const revRef = db.collection('platform_revenue').doc(`reversal_dispute_${dispute.id}`);
  await db.runTransaction(async (t) => {
    const revSnap = await t.get(revRef);
    if (!revSnap.exists) return;
    const rev = revSnap.data();
    if (rev.restoredAt) return;
    const uid = rev.userId;
    const coins = Math.max(0, Math.round(Number(rev.coinsClawedBack) || 0));
    const allocRef = rev.allocationId ? db.collection('coin_allocations').doc(rev.allocationId) : null;
    const allocSnap = allocRef ? await t.get(allocRef) : null;
    const balance = uid ? await readCoinBalance(t, uid, { fallbackToPublic: true }) : null;
    const adRestoreCents = Math.max(0, Math.round(Number(rev.adDepositReversedCents) || 0));
    const advertiserId = rev.advertiserId || null;
    const adAccRef = advertiserId && adRestoreCents > 0
      ? db.collection('ad_accounts').doc(advertiserId)
      : null;
    const adAccSnap = adAccRef ? await t.get(adAccRef) : null;

    if (uid && coins > 0) {
      const newBalance = balance.coins + coins;
      writeCoinBalance(t, uid, { coins: newBalance });
      const txRef = db.collection('coin_transactions').doc();
      t.set(txRef, {
        userId: uid,
        type: 'credit',
        amount: coins,
        reason: 'dispute_won_restore',
        metadata: { disputeId: dispute.id },
        idempotencyKey: `dispute_won_${dispute.id}`,
        balanceAfter: newBalance,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      createLedgerEntry(t, 'system:coin_supply', `users:${uid}`, coins, {
        reason: 'dispute_won_restore',
        transactionId: txRef.id,
      });
      t.set(db.collection('system').doc('coin_supply'), {
        totalCoins: admin.firestore.FieldValue.increment(coins),
      }, { merge: true });
    }

    const voidCoins = Math.max(0, Math.round(Number(rev.allocationCoinsVoided) || 0));
    if (allocSnap?.exists && voidCoins > 0) {
      t.update(allocRef, {
        remainingCoins: admin.firestore.FieldValue.increment(voidCoins),
        remainingValueMinor: admin.firestore.FieldValue.increment(
          Math.max(0, Math.round(Number(rev.allocationValueVoided) || 0))
        ),
        refundedAt: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        version: admin.firestore.FieldValue.increment(1),
      });
    }

    if (adAccRef && adAccSnap?.exists) {
        const adBalance = Math.max(0, Number(adAccSnap.data()?.balanceCents) || 0);
        t.update(adAccRef, {
          balanceCents: adBalance + adRestoreCents,
          refundedCents: admin.firestore.FieldValue.increment(-adRestoreCents),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        t.set(db.collection('ad_billing_ledger').doc(), {
          advertiserId,
          campaignId: null,
          type: 'dispute_won_restore',
          amountCents: adRestoreCents,
          currency: 'USD',
          balanceAfterCents: adBalance + adRestoreCents,
          reason: 'dispute_won_restore',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
    }
    t.update(revRef, { restoredAt: admin.firestore.FieldValue.serverTimestamp() });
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
  const eventId = event?.id ? String(event.id) : null;
  const eventRef = eventId ? db.collection('stripe_webhook_events').doc(eventId) : null;

  if (eventRef) {
    try {
      const claim = await db.runTransaction(async (tx) => {
        const snap = await tx.get(eventRef);
        const existing = snap.exists ? snap.data() : null;
        if (existing?.status === 'processed') {
          return { duplicate: true };
        }
        tx.set(eventRef, {
          eventId,
          type: event.type || 'unknown',
          status: 'processing',
          attempts: admin.firestore.FieldValue.increment(1),
          ...(snap.exists ? {} : { createdAt: admin.firestore.FieldValue.serverTimestamp() }),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        return { duplicate: false };
      });
      if (claim.duplicate) {
        res.json({ received: true, duplicate: true });
        return;
      }
    } catch (claimErr) {
      logger.warn('Stripe webhook event dedupe claim failed; proceeding safely', {
        eventId,
        error: claimErr?.message,
      });
    }
  }

  try {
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
        // Only an invoice for the subscription this account actually owns may
        // move revenue or grant coins. A one-off invoice (or an invoice for a
        // superseded subscription) must not create a phantom active plan.
        if (!subscriptionId || !subData.stripeSubscriptionId
          || subData.stripeSubscriptionId !== subscriptionId) {
          break;
        }
        const billingReason = invoice.billing_reason || '';
        const invoiceSettled = invoice.paid === true || Number(invoice.amount_paid || 0) > 0;
        // A zero-total invoice (100% discount/credit) is settled but paid no
        // cash; it must not mint the paid monthly coin grant.
        const invoicePaid = Number(invoice.amount_paid || 0) > 0;
        if (!invoiceSettled) break;
        const periodEnd = Number(invoice.lines?.data?.[0]?.period?.end || invoice.period_end || 0);
        const renewedPeriodEnd = periodEnd
          ? admin.firestore.Timestamp.fromMillis(periodEnd * 1000)
          : (subData.currentPeriodEnd || null);
        await subRef.set({
          status: 'active',
          latestInvoice: invoice.id,
          currentPeriodEnd: renewedPeriodEnd,
          gracePeriodEndsAt: null,
          lastPaymentFailedAt: null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        // Every other lifecycle branch mirrors the entitlement; this one used
        // to leave users/{uid} at past_due after a successful renewal.
        await syncUserSubscriptionEntitlement(userId, {
          ...subData,
          status: 'active',
          currentPeriodEnd: renewedPeriodEnd,
          gracePeriodEndsAt: null,
          lastPaymentFailedAt: null,
        });
        const tier = subData.tier;
        const coinAmount = SUBSCRIPTION_TIERS[tier]?.coinsPerMonth || subData.coinsPerMonth || 0;
        const grantsCoins = billingReason === 'subscription_cycle'
          || billingReason === 'manual';
        // Revenue reflects actual settled cash excluding pass-through tax (0-paid coupon invoices record 0).
        const actualPaidTotalCents = Math.max(0, Math.round(Number(invoice.amount_paid || 0)));
        const taxCents = Math.max(0, Math.round(Number(invoice.tax || 0)));
        const invoiceGrossCents = actualPaidTotalCents > 0
          ? Math.max(0, actualPaidTotalCents - Math.min(taxCents, actualPaidTotalCents))
          : 0;
        const eligibleNetMinor = invoicePaid && coinAmount > 0 && invoiceGrossCents > 0
          ? computeAllocationEligibleNetMinor(invoiceGrossCents)
          : 0;
        // 100% of net cash backing the coin grant remains deferred in coin_allocations until redeemed.
        const allocatedCoinLiabilityMinor = invoicePaid && coinAmount > 0 ? eligibleNetMinor : 0;
        const subEcon = computeCashEconomics({
          grossUsdCents: invoiceGrossCents,
          coinsLiabilityCents: allocatedCoinLiabilityMinor,
        });
        // Subscription cash revenue. Deterministic id = the Stripe invoice, so
        // a webhook redelivery cannot double-count MRR.
        await db.collection('platform_revenue').doc(`invoice_${invoice.id}`).set({
          type: 'subscription_invoice',
          accountingCategory: 'recognized_subscription_margin',
          userId,
          tier: subData.tier || null,
          invoiceId: invoice.id,
          subscriptionId: subscriptionId || null,
          grossCents: invoiceGrossCents,
          taxCents: Math.max(0, Number(invoice.tax || 0)),
          stripeFeeCents: subEcon.stripeFeeCents,
          reserveCents: subEcon.reserveCents,
          coinLiabilityCents: allocatedCoinLiabilityMinor,
          allocatedCoinLiabilityMinor,
          recognizedGrossCents: Math.max(0, subEcon.netProfitCents),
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
        if (coinAmount > 0 && grantsCoins && invoicePaid) {
          // Grant idempotently, keyed on the Stripe invoice id so redelivered
          // webhook events can never double-credit.
          const ledgerRef = invoiceLedgerRef;
          const granted = await createFirestoreTransaction(async (t) => {
            const ledgerSnap = await t.get(ledgerRef);
            if (ledgerSnap.exists) return false;
            const creditedBalance = await creditSubscriptionCoins(t, {
              userId, tier, coinsPerMonth: coinAmount, idempotencyKey: invoiceKey,
              grossPurchaseMinor: invoiceGrossCents, invoiceId: invoice.id,
            });
            t.set(ledgerRef, {
              function: 'stripeWebhook', userId, result: { success: true, coins: coinAmount },
              processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            });
            // An existing allocation means this invoice was already granted
            // (e.g. the first month was credited by createSubscription).
            return creditedBalance !== null;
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
      // Mark past_due with a 72-hour grace deadline and alert the subscriber so they can update their card.
      const invoice = event.data.object;
      const failedQuery = await db.collection('users_private')
        .where('stripeCustomerId', '==', invoice.customer).limit(1).get();
      if (!failedQuery.empty) {
        const subUid = failedQuery.docs[0].id;
        const subRef = db.collection('subscriptions').doc(subUid);
        const subSnap = await subRef.get();
        const storedId = subSnap.exists ? subSnap.data().stripeSubscriptionId : null;
        if (!invoice.subscription || !storedId || storedId !== invoice.subscription) break;
        const graceEndsAt = admin.firestore.Timestamp.fromMillis(Date.now() + SUBSCRIPTION_GRACE_PERIOD_MS);
        await subRef.set({
          status: 'past_due',
          lastPaymentFailedAt: admin.firestore.FieldValue.serverTimestamp(),
          gracePeriodEndsAt: graceEndsAt,
          lastFailedInvoice: invoice.id || null,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        await syncUserSubscriptionEntitlement(subUid, {
          ...(subSnap.data() || {}),
          status: 'past_due',
          gracePeriodEndsAt: graceEndsAt,
        });
        await Promise.allSettled([
          writeNotification(subUid, {
            type: 'subscription_payment_failed',
            senderId: 'system',
            title: 'Subscription renewal payment failed',
            message: 'We could not charge your renewal card. Your plan stays active for a 72-hour grace window—update your payment method to avoid interruption.',
            actionUrl: '/subscription',
            metadata: { invoiceId: invoice.id || null, gracePeriodHours: 72 },
          }),
          enqueuePush(subUid, {
            title: 'Action needed: Subscription payment failed',
            body: 'Update your card within 72 hours to keep your subscription active.',
            type: 'subscription_payment_failed',
          }),
        ]);
      }
      break;
    }

    case 'payment_intent.succeeded': {
      // Async reconciliation fallback for 3DS / off-tab completions of coin purchases.
      const pi = event.data.object || {};
      const piMeta = pi.metadata || {};
      // A PaymentIntent minted by the Supabase gateway is credited by that
      // gateway's webhook from its own ledger. Crediting it here too would
      // double-fund the purchase through two independent idempotency stores
      // (N1009).
      if (String(piMeta.gateway || '').startsWith('supabase_')) break;
      if (piMeta.userId && piMeta.packageId && piMeta.idempotencyKey && COIN_PACKAGES[piMeta.packageId]) {
        const pkg = COIN_PACKAGES[piMeta.packageId];
        const key = generateIdempotencyKey(piMeta.idempotencyKey);
        const reconSnap = await db.collection('payment_reconciliation').doc(`coin_${key}`).get().catch(() => null);
        if (!reconSnap?.exists && Number(pi.amount) === pkg.priceUsdCents) {
          await creditVerifiedCoinPurchase({
            uid: piMeta.userId,
            key,
            packageId: piMeta.packageId,
            pkg,
            paymentIntent: pi,
            deviceMetadata: { platform: 'stripe_webhook' },
            functionName: 'purchaseCoins',
          }).catch((err) => {
            logger.warn('payment_intent.succeeded coin fulfillment skipped or failed', {
              paymentIntentId: pi.id,
              error: err?.message,
            });
          });
        }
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
        const subRef = db.collection('subscriptions').doc(updatedQuery.docs[0].id);
        const subSnap = await subRef.get();
        const storedId = subSnap.exists ? subSnap.data().stripeSubscriptionId : null;
        if (!storedId || !subscription.id || storedId !== subscription.id) break;
        const rawStatus = String(subscription.status || 'inactive');
        const status = rawStatus;
        const periodEnd = Number(subscription.current_period_end || 0);
        await subRef.set({
          status,
          cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
          ...(periodEnd ? { currentPeriodEnd: admin.firestore.Timestamp.fromMillis(periodEnd * 1000) } : {}),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        await syncUserSubscriptionEntitlement(updatedQuery.docs[0].id, {
          ...(subSnap.data() || {}),
          status,
          cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
          ...(periodEnd ? { currentPeriodEnd: new Date(periodEnd * 1000) } : {}),
        });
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
        const subRef = db.collection('subscriptions').doc(delQuery.docs[0].id);
        const subSnap = await subRef.get();
        const storedId = subSnap.exists ? subSnap.data().stripeSubscriptionId : null;
        if (!storedId || !subscription.id || storedId !== subscription.id) break;
        await subRef.set({
          status: 'canceled',
          endedAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        await syncUserSubscriptionEntitlement(delQuery.docs[0].id, {
          ...(subSnap.data() || {}),
          status: 'canceled',
        });
      }
      break;
    }

    case 'charge.refunded': {
      const charge = event.data.object || {};
      // A charge can be refunded in several partial events. Apply every refund
      // id in the payload (each reversal is idempotent on the refund id), not
      // only the newest: out-of-order or missed webhook deliveries must not
      // leave an earlier partial refund unaccounted for.
      const refunds = Array.isArray(charge.refunds?.data) ? charge.refunds.data : [];
      if (refunds.length > 0) {
        for (const refund of refunds) {
          await _applyStripeReversal({
            db,
            eventType: 'refund',
            objectId: refund.id,
            customerId: charge.customer || null,
            paymentIntentId: charge.payment_intent || null,
            invoiceId: charge.invoice || null,
            refundAmountCents: Number(refund.amount ?? 0),
            currency: refund.currency || charge.currency || 'usd',
            reason: refund.reason || 'charge_refunded',
            metadata: charge.metadata || {},
            isDispute: false,
          });
        }
      } else {
        // Minimal webhook payloads may omit the refund list; fall back to the
        // charge-level total, keyed on the charge.
        await _applyStripeReversal({
          db,
          eventType: 'refund',
          objectId: charge.id,
          customerId: charge.customer || null,
          paymentIntentId: charge.payment_intent || null,
          invoiceId: charge.invoice || null,
          refundAmountCents: Number(charge.amount_refunded ?? charge.amount ?? 0),
          currency: charge.currency || 'usd',
          reason: 'charge_refunded',
          metadata: charge.metadata || {},
          isDispute: false,
        });
      }
      break;
    }

    case 'charge.dispute.created': {
      const dispute = event.data.object || {};
      // Disputes omit customer/metadata and subscription renewals have no
      // payment_orders row. Retrieve the intent to learn its invoice so the
      // subscriber and the renewal coin lot can be resolved.
      let invoiceId = null;
      if (dispute.payment_intent) {
        try {
          const intent = await getStripe().paymentIntents.retrieve(dispute.payment_intent);
          invoiceId = intent?.invoice || null;
        } catch (intentErr) {
          logger.warn('Could not resolve disputed payment intent invoice', {
            disputeId: dispute.id, error: intentErr?.message,
          });
        }
      }
      await _applyStripeReversal({
        db,
        eventType: 'dispute',
        objectId: dispute.id,
        customerId: dispute.customer || null,
        paymentIntentId: dispute.payment_intent || null,
        invoiceId,
        refundAmountCents: Number(dispute.amount || 0),
        currency: dispute.currency || 'usd',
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
          disputeFeeCents: STRIPE_DISPUTE_FEE_CENTS,
          // The dispute fee is a cost even when the chargeback is won.
          netProfitCents: wonCents - STRIPE_DISPUTE_FEE_CENTS,
          currency: dispute.currency || 'usd',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        await restoreDisputeClawback(dispute);
        const disputeUserId = await resolveReversalUserId(db, {
          paymentIntentId: dispute.payment_intent || null,
          metadata: dispute.metadata || {},
        });
        if (disputeUserId) {
          const privateRef = db.collection('users_private').doc(disputeUserId);
          await db.runTransaction(async (t) => {
            const privateSnap = await t.get(privateRef);
            if (!privateSnap.exists) return;
            const current = privateSnap.data() || {};
            const sources = Array.isArray(current.payoutHoldSources)
              ? current.payoutHoldSources
              : null;
            // Legacy holds have no source list; leave them for admin review.
            if (!sources) return;
            const remaining = sources.filter((source) => source !== `dispute_${dispute.id}`);
            const patch = {
              payoutHoldSources: remaining,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (remaining.length === 0) {
              patch.payoutHold = false;
              patch.payoutHoldClearedAt = admin.firestore.FieldValue.serverTimestamp();
              patch.disputeHoldReason = admin.firestore.FieldValue.delete();
            }
            t.set(privateRef, patch, { merge: true });
          });
        }
      }
      break;
    }

    case 'payout.failed':
    case 'payout.canceled': {
      const payout = event.data.object || {};
      const result = await reverseFailedPayout(payout.id, {
        reason: payout.failure_message || payout.failure_code || event.type,
        createLedgerEntry,
      });
      logger.info('Stripe payout failure processed', {
        payoutId: payout.id, withdrawalId: result.withdrawalId || null, reversed: !!result.success,
      });
      break;
    }

    case 'payout.paid': {
      const payout = event.data.object || {};
      const paidQuery = await db.collection('withdrawal_requests')
        .where('stripePayoutId', '==', payout.id).limit(1).get();
      if (!paidQuery.empty) {
        await paidQuery.docs[0].ref.set({
          providerPayoutStatus: 'paid',
          payoutPaidAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }
      break;
    }

    case 'transfer.reversed': {
      const transfer = event.data.object || {};
      const transferId = transfer.id || transfer.transfer || null;
      const latestReversal = Array.isArray(transfer.reversals?.data) && transfer.reversals.data.length > 0
        ? transfer.reversals.data[0]
        : null;
      const outcome = await reverseCreatorPayoutTransfer({
        transferId,
        amountReversedMinor: transfer.amount_reversed ?? latestReversal?.amount ?? null,
        reversalId: latestReversal?.id || null,
        reason: 'stripe_transfer_reversed',
      });
      logger.warn('Stripe Connect transfer reversal processed', {
        transferId,
        payoutId: outcome.payoutId || null,
        reversed: Boolean(outcome.reversed),
      });
      break;
    }

    default:
      logger.info('Unhandled webhook event type', { type: event.type });
  }

  if (eventRef) {
    await eventRef.set({
      status: 'processed',
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true }).catch(() => {});
  }

  res.json({ received: true });
  } catch (err) {
    logger.error('Stripe webhook handler failed', {
      eventId,
      type: event?.type || null,
      error: err?.message,
    });
    if (eventRef) {
      await eventRef.set({
        status: 'failed',
        lastError: String(err?.message || 'Unknown webhook error').slice(0, 500),
        failedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }
    const alertId = eventId || `evt_${Date.now()}`;
    await Promise.allSettled([
      db.collection('admin_notifications').doc(`stripe_wh_err_${alertId}`).set({
        type: 'stripe_webhook_failed',
        eventId,
        eventType: event?.type || 'unknown',
        error: String(err?.message || 'Unknown webhook error').slice(0, 500),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }),
      db.collection('payment_reconciliation').doc(`wh_${alertId}`).set({
        type: 'stripe_webhook_failed',
        status: 'unsettled_payment',
        eventId,
        eventType: event?.type || 'unknown',
        error: String(err?.message || 'Unknown webhook error').slice(0, 500),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true }),
    ]);
    res.status(500).json({ received: false, error: 'Webhook processing failed' });
  }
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

const MAX_ADS_PER_USER_PER_DAY = require('./levelConfig.cjs').MAX_ADS_PER_USER_PER_DAY;
const serverTS = () => admin.firestore.FieldValue.serverTimestamp();

/**
 * Credit a monthly subscription grant as a real double-entry transaction.
 * Shared by createSubscription (first month) and the invoice.payment_succeeded
 * webhook (renewals) so the ledger shape can never diverge between them.
 * Must run inside a Firestore transaction; idempotencyKey makes retries safe.
 */
async function creditSubscriptionCoins(t, { userId, tier, coinsPerMonth, idempotencyKey, grossPurchaseMinor = null, invoiceId = null }) {
  if (!coinsPerMonth || coinsPerMonth <= 0) return null;
  const userRef = admin.firestore().collection('users').doc(userId);
  const userSnap = await t.get(userRef);
  if (!userSnap.exists) return null;

  // A subscription grant is paid credits, not a free faucet. It creates the
  // same verified allocation a one-off purchase does, funded by the
  // subscription price, so a later gift can pay a creator without inventing
  // cash. The deterministic allocation id makes a webhook retry a no-op.
  // Invoice-keyed id when available so a refund/dispute can resolve the exact
  // purchased lot; falls back to the idempotency key for legacy callers.
  const allocationRef = admin.firestore().collection('coin_allocations')
    .doc(invoiceId ? `alloc_sub_invoice_${invoiceId}` : `alloc_sub_${idempotencyKey}`);
  const allocationSnap = await t.get(allocationRef);
  if (allocationSnap.exists) return null;

  const tierConfig = SUBSCRIPTION_TIERS[tier] || {};
  const grossMinor = Math.max(0, Math.round(Number(grossPurchaseMinor ?? tierConfig.priceUsdCents) || 0));
  const econ = computeCashEconomics({ grossUsdCents: grossMinor, coinsLiabilityCents: 0 });
  const eligibleNetValueMinor = Math.max(0, grossMinor - econ.stripeFeeCents - econ.reserveCents);

  const { coins: oldBalance } = await readCoinBalance(t, userId, { fallbackToPublic: true });
  const newBalance = oldBalance + coinsPerMonth;
  writeCoinBalance(t, userId, { coins: newBalance });

  const txRef = admin.firestore().collection('coin_transactions').doc();
  t.set(txRef, {
    userId, type: 'credit', amount: coinsPerMonth, reason: 'subscription',
    metadata: { tier, ...(invoiceId ? { invoiceId } : {}) }, idempotencyKey,
    balanceAfter: newBalance, createdAt: serverTS(),
    expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
  });
  t.set(allocationRef, {
    uid: userId,
    purchaseId: `sub_${idempotencyKey}`,
    provider: 'stripe',
    providerPaymentId: null,
    originalCoins: coinsPerMonth,
    remainingCoins: coinsPerMonth,
    currency: 'USD',
    grossPurchaseMinor: grossMinor,
    taxMinor: 0,
    processingFeeMinor: econ.stripeFeeCents,
    reserveMinor: econ.reserveCents,
    eligibleNetValueMinor,
    remainingValueMinor: eligibleNetValueMinor,
    purchaseStatus: 'settled',
    allocationMethod: 'fifo',
    catalogueVersion: 1,
    productId: `subscription_${tier}`,
    storefront: 'stripe_subscription',
    createdAt: serverTS(),
    updatedAt: serverTS(),
    version: 1,
  });
  t.set(admin.firestore().collection('coin_ledger').doc(), {
    uid: userId,
    transactionId: txRef.id,
    allocationId: allocationRef.id,
    coinUnits: coinsPerMonth,
    valueMinor: eligibleNetValueMinor,
    currency: 'USD',
    entryType: 'subscription_grant',
    direction: 'credit',
    sourceType: 'subscription',
    sourceId: allocationRef.id,
    idempotencyKey,
    createdAt: serverTS(),
    schemaVersion: 1,
  });
  const supplyRef = admin.firestore().collection('system').doc('coin_supply');
  t.set(supplyRef, {
    totalCoins: admin.firestore.FieldValue.increment(coinsPerMonth),
    purchasedCoins: admin.firestore.FieldValue.increment(coinsPerMonth),
  }, { merge: true });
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
/**
 * A `confirm: true` PaymentIntent can return without settling (3DS required,
 * manual capture, or async processing). Never leave an authorized/processing
 * charge without either a credit or a refund: cancel the intent, and if Stripe
 * refuses because it already settled, record a reconciliation row so support
 * can refund it.
 */
async function cancelUnsettledPaymentIntent({ stripe, paymentIntent, reconciliationRef, fields }) {
  if (!paymentIntent) return;
  const status = paymentIntent.status;
  if (!['requires_action', 'requires_capture', 'processing'].includes(status)) return;
  try {
    await stripe.paymentIntents.cancel(paymentIntent.id);
  } catch (cancelErr) {
    await reconciliationRef.set({
      ...fields,
      status: 'unsettled_payment',
      paymentIntentStatus: status,
      paymentIntentId: paymentIntent.id,
      cancelError: String(cancelErr?.message || '').slice(0, 500),
      updatedAt: serverTS(),
    }, { merge: true }).catch((writeErr) => {
      logger.error('Unsettled payment reconciliation write failed', {
        paymentIntentId: paymentIntent.id, error: writeErr?.message,
      });
    });
    throw new functions.https.HttpsError(
      'internal',
      'Your payment could not be finalized and is being reconciled. Support has been notified.'
    );
  }
}

/**
 * A card payment settled but the Firestore credit failed. Refund the
 * PaymentIntent and record the outcome; if the refund itself fails, leave a
 * manual-review row so the buyer is not silently out of pocket.
 */
async function refundUncreditedCoinPurchase({ stripe, uid, key, packageId, paymentIntent, reason }) {
  const reconciliationRef = admin.firestore().collection('payment_reconciliation').doc(`coin_${key}`);
  // A concurrent retry may have committed the grant after this call's
  // transaction failed. Never refund a purchase whose ledger row exists.
  const [ledgerSnap, orderSnap, allocationSnap] = await Promise.all([
    admin.firestore().collection('idempotency_ledger').doc(key).get(),
    admin.firestore().collection('payment_orders').doc(`po_${key}`).get(),
    admin.firestore().collection('coin_allocations').doc(`alloc_${key}`).get(),
  ]);
  if (ledgerSnap.exists || orderSnap.exists || allocationSnap.exists) {
    logger.warn('Skipping coin purchase refund: grant already committed', { uid, key });
    return false;
  }
  const base = {
    type: 'coin_purchase_uncredited',
    userId: uid,
    packageId,
    idempotencyKey: key,
    stripePaymentIntentId: paymentIntent?.id || null,
    amountCents: paymentIntent?.amount || null,
    reason: String(reason || '').slice(0, 500),
    updatedAt: serverTS(),
  };
  // Record the refund intent BEFORE moving money. If the process dies between
  // the Stripe refund and the final reconciliation write, a retry must see the
  // pending row and refuse to credit the (already refunded) charge.
  try {
    await reconciliationRef.set({ ...base, status: 'refund_pending' }, { merge: true });
  } catch (writeErr) {
    logger.error('Coin purchase refund reconciliation could not be recorded; refund not attempted', {
      uid, key, error: writeErr?.message,
    });
    throw new functions.https.HttpsError(
      'internal',
      'Your payment succeeded but the coins could not be credited and the refund is being reconciled. Support has been notified.'
    );
  }
  let refund;
  try {
    refund = await stripe.refunds.create({
      payment_intent: paymentIntent.id,
      reason: 'requested_by_customer',
      metadata: { userId: uid, packageId, idempotencyKey: key, cause: 'coin_credit_failed' },
    }, { idempotencyKey: `refund_${key}` });
  } catch (refundErr) {
    logger.error('Coin purchase refund failed; manual review required', {
      uid, packageId, paymentIntentId: paymentIntent?.id, error: refundErr?.message,
    });
    await reconciliationRef.set({
      ...base,
      status: 'refund_failed',
      refundError: String(refundErr?.message || '').slice(0, 500),
    }, { merge: true }).catch((writeErr) => {
      logger.error('Coin purchase reconciliation write failed', { uid, key, error: writeErr?.message });
    });
    return false;
  }
  // The refund is the money movement; a failed reconciliation write must not
  // turn a completed refund into a reported refund failure.
  await reconciliationRef.set(
    { ...base, status: 'refunded', refundId: refund?.id || null },
    { merge: true }
  ).catch((writeErr) => {
    logger.error('Coin purchase reconciliation write failed after refund', { uid, key, error: writeErr?.message });
  });
  return true;
}

async function creditVerifiedCoinPurchase({
  uid,
  key,
  packageId,
  pkg,
  paymentIntent,
  deviceMetadata = {},
  functionName = 'purchaseCoins',
}) {
  const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
  const allocationRef = admin.firestore().collection('coin_allocations').doc(`alloc_${key}`);
  const orderRef = admin.firestore().collection('payment_orders').doc(`po_${key}`);
  return createFirestoreTransaction(async (t) => {
    const ledgerSnap = await t.get(ledgerRef);
    if (ledgerSnap.exists) {
      assertIdempotencyScope(ledgerSnap.data(), functionName);
      if (ledgerSnap.data().userId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      return ledgerSnap.data().result;
    }

    // The ledger row expires after 30 days; the allocation and order are
    // permanent financial records. A succeeded PaymentIntent can be confirmed
    // again after that TTL, so these durable markers must also block a replay.
    const [allocationSnap, orderSnap] = await Promise.all([t.get(allocationRef), t.get(orderRef)]);
    if (allocationSnap.exists || orderSnap.exists) {
      const existing = allocationSnap.exists ? allocationSnap.data() : orderSnap.data();
      const existingUid = existing?.uid || existing?.userId || null;
      if (existingUid && existingUid !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Purchase record belongs to another user.');
      }
      const { coins: currentBalance } = await readCoinBalance(t, uid, { fallbackToPublic: true });
      return {
        success: true,
        newBalance: currentBalance,
        coinsAdded: 0,
        duplicate: true,
        alreadyProcessed: true,
        allocationId: allocationSnap.exists ? allocationRef.id : null,
        transactionId: null,
      };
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
      metadata: { packageId, platform: deviceMetadata.platform || 'web', charged: true },
      idempotencyKey: key, balanceAfter: newBalance,
      createdAt: serverTS(), expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    });
    createLedgerEntry(t, 'system:coin_supply', `users:${uid}`, pkg.coins, { reason: 'purchase', transactionId: txRef.id });

    const coinEcon = computeCashEconomics({
      grossUsdCents: pkg.priceUsdCents,
      coinsLiabilityCents: 0,
    });
    const eligibleNetValueMinor = Math.max(
      0,
      pkg.priceUsdCents - coinEcon.stripeFeeCents - coinEcon.reserveCents
    );
    t.set(allocationRef, {
      uid,
      purchaseId: `po_${key}`,
      provider: 'stripe',
      providerPaymentId: paymentIntent.id,
      originalCoins: pkg.coins,
      remainingCoins: pkg.coins,
      currency: 'USD',
      grossPurchaseMinor: pkg.priceUsdCents,
      taxMinor: 0,
      processingFeeMinor: coinEcon.stripeFeeCents,
      reserveMinor: coinEcon.reserveCents,
      eligibleNetValueMinor,
      remainingValueMinor: eligibleNetValueMinor,
      purchaseStatus: 'settled',
      allocationMethod: 'fifo',
      catalogueVersion: 1,
      productId: packageId,
      storefront: deviceMetadata.platform || 'web',
      createdAt: serverTS(),
      updatedAt: serverTS(),
      version: 1,
    });
    t.set(orderRef, {
      uid,
      productId: packageId,
      productType: 'coin_package',
      provider: 'stripe',
      providerPaymentId: paymentIntent.id,
      storefront: deviceMetadata.platform || 'web',
      currency: 'USD',
      amountMinor: pkg.priceUsdCents,
      taxMinor: 0,
      feeMinor: coinEcon.stripeFeeCents,
      netSettledMinor: eligibleNetValueMinor,
      status: 'verified',
      catalogueVersion: 1,
      idempotencyKey: key,
      createdAt: serverTS(),
      verifiedAt: serverTS(),
    });
    t.set(admin.firestore().collection('coin_ledger').doc(), {
      uid,
      transactionId: txRef.id,
      allocationId: allocationRef.id,
      coinUnits: pkg.coins,
      valueMinor: eligibleNetValueMinor,
      currency: 'USD',
      entryType: 'purchase',
      direction: 'credit',
      sourceType: 'coin_purchase',
      sourceId: allocationRef.id,
      idempotencyKey: key,
      createdAt: serverTS(),
      schemaVersion: 1,
    });
    const resultData = {
      success: true,
      newBalance,
      coinsAdded: pkg.coins,
      transactionId: txRef.id,
      allocationId: allocationRef.id,
      eligibleNetValueMinor,
    };
    t.set(ledgerRef, {
      function: functionName, userId: uid, packageId, result: resultData,
      processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const supplyRef = admin.firestore().collection('system').doc('coin_supply');
    t.set(supplyRef, {
      totalCoins: admin.firestore.FieldValue.increment(pkg.coins),
      purchasedCoins: admin.firestore.FieldValue.increment(pkg.coins),
    }, { merge: true });
    t.set(admin.firestore().collection('platform_revenue').doc(`coin_${key}`), {
      type: 'coin_purchase',
      accountingCategory: 'deferred_coin_inflow',
      userId: uid,
      packageId,
      grossCents: pkg.priceUsdCents,
      cashInflowGrossCents: pkg.priceUsdCents,
      stripeFeeCents: coinEcon.stripeFeeCents,
      reserveCents: coinEcon.reserveCents,
      purchasedCreditLiabilityMinor: eligibleNetValueMinor,
      deferredLiabilityMinor: eligibleNetValueMinor,
      recognizedGrossCents: 0,
      recognizedProfitCents: 0,
      netRevenueCents: coinEcon.netRevenueCents,
      netProfitCents: 0,
      marginBps: coinEcon.marginBps,
      currency: 'usd',
      stripePaymentIntentId: paymentIntent.id,
      idempotencyKey: key,
      createdAt: serverTS(),
    });
    return resultData;
  });
}

exports.purchaseCoins = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.coin_purchases'))) {
      throw new functions.https.HttpsError('unavailable', 'Coin purchases are temporarily paused.');
    }
    const { packageId, paymentMethodId, deviceMetadata = {}, allow3ds = false } = data || {};
    const pkg = COIN_PACKAGES[packageId];
    if (!pkg) throw new functions.https.HttpsError('invalid-argument', 'Invalid coin package.');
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
    const prior = await existingIdempotentResult(ledgerRef, uid, 'purchaseCoins');
    if (prior) {
      if (prior.data?.packageId && prior.data.packageId !== packageId) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'This idempotency key was already used for a different coin package.'
        );
      }
      return prior.result;
    }

    const reconciliationSnap = await admin.firestore()
      .collection('payment_reconciliation').doc(`coin_${key}`).get();
    if (reconciliationSnap.exists) {
      const status = reconciliationSnap.data()?.status;
      throw new functions.https.HttpsError(
        'failed-precondition',
        status === 'refund_failed' || status === 'unsettled_payment' || status === 'refund_pending'
          ? 'This payment is under manual review. Support has been notified.'
          : 'This payment was refunded because the coins could not be credited. Please start a new purchase.'
      );
    }

    const customer = await getOrCreateStripeCustomer(uid);
    const paymentIntent = await stripe.paymentIntents.create({
      amount: pkg.priceUsdCents,
      currency: 'usd',
      payment_method: paymentMethodId,
      customer: customer.id,
      confirm: true,
      ...(allow3ds ? {} : { off_session: true }),
      metadata: { userId: uid, packageId, idempotencyKey: key },
    }, { idempotencyKey: `pi_${key}` });

    if (allow3ds && paymentIntent?.status === 'requires_action' && paymentIntent?.client_secret) {
      return {
        success: false,
        requiresAction: true,
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        idempotencyKey: key,
      };
    }

    if (!paymentIntent || paymentIntent.status !== 'succeeded') {
      await cancelUnsettledPaymentIntent({
        stripe,
        paymentIntent,
        reconciliationRef: admin.firestore().collection('payment_reconciliation').doc(`coin_${key}`),
        fields: { type: 'coin_purchase_unsettled', userId: uid, idempotencyKey: key, amountCents: pkg.priceUsdCents },
      });
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Payment not completed (status: ${paymentIntent?.status || 'unknown'}). Please complete authentication and try again.`
      );
    }

    let result;
    try {
      result = await creditVerifiedCoinPurchase({
        uid,
        key,
        packageId,
        pkg,
        paymentIntent,
        deviceMetadata,
        functionName: 'purchaseCoins',
      });
    } catch (grantErr) {
      let committedSnap;
      try {
        committedSnap = await ledgerRef.get();
      } catch (readErr) {
        logger.error('Coin purchase outcome unknown after transaction error', { uid, key, error: readErr?.message });
        throw new functions.https.HttpsError(
          'internal',
          'Your purchase is being reconciled. Please contact support if the coins do not appear.'
        );
      }
      if (committedSnap.exists) {
        if (committedSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        logger.warn('Coin purchase committed despite transaction error', { uid, key });
        return committedSnap.data().result;
      }
      const refunded = await refundUncreditedCoinPurchase({
        stripe,
        uid,
        key,
        packageId,
        paymentIntent,
        reason: grantErr?.message || 'coin credit failed',
      });
      if (!refunded) {
        const committed = await ledgerRef.get().catch(() => null);
        if (committed?.exists && committed.data().userId === uid) {
          return committed.data().result;
        }
      }
      logEvent('purchase_coins_uncredited', { uid, packageId, refunded, error: grantErr?.message });
      throw new functions.https.HttpsError(
        refunded ? 'aborted' : 'internal',
        refunded
          ? 'Your payment was refunded because the coins could not be credited. Please try again.'
          : 'Your payment succeeded but the coins could not be credited. Support has been notified.'
      );
    }

    logEvent('purchase_coins_success', { uid, packageId, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

exports.confirmCoinPurchaseIntent = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.coin_purchases'))) {
      throw new functions.https.HttpsError('unavailable', 'Coin purchases are temporarily paused.');
    }
    const { packageId, paymentIntentId, deviceMetadata = {} } = data || {};
    const pkg = COIN_PACKAGES[packageId];
    if (!pkg) throw new functions.https.HttpsError('invalid-argument', 'Invalid coin package.');
    if (!paymentIntentId || typeof paymentIntentId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'paymentIntentId is required.');
    }
    const stripe = getStripe();
    if (!stripe) {
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
    }
    await checkRateLimit(uid, 'confirmCoinPurchaseIntent', 10, 60000);

    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId.trim());
    if (
      !paymentIntent ||
      paymentIntent.metadata?.userId !== uid ||
      paymentIntent.metadata?.packageId !== packageId
    ) {
      throw new functions.https.HttpsError('permission-denied', 'PaymentIntent does not match this user or package.');
    }
    // The Supabase gateway stamps its PaymentIntents so only its ledger may
    // credit them. Confirming one here would fund both ledgers from one charge.
    if (paymentIntent.metadata?.gateway === 'supabase_coin_purchase') {
      throw new functions.https.HttpsError('permission-denied', 'PaymentIntent belongs to another payment gateway.');
    }

    // The PaymentIntent is the money movement, so its server-stamped key is the
    // only valid idempotency scope. Trusting the client key let one paid intent
    // mint its coin package again on every call with a fresh key.
    const key = generateIdempotencyKey(paymentIntent.metadata?.idempotencyKey || paymentIntent.id);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, uid, 'purchaseCoins');
    if (prior) return prior.result;

    const reconciliationSnap = await admin.firestore()
      .collection('payment_reconciliation').doc(`coin_${key}`).get();
    if (reconciliationSnap.exists) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This purchase is under reconciliation review or was refunded.'
      );
    }
    if (Number(paymentIntent.amount) !== pkg.priceUsdCents || String(paymentIntent.currency || '').toLowerCase() !== 'usd') {
      throw new functions.https.HttpsError('failed-precondition', 'PaymentIntent amount or currency mismatch.');
    }
    if (paymentIntent.status !== 'succeeded') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `Payment not completed (status: ${paymentIntent.status || 'unknown'}). Please finish authentication.`
      );
    }

    let result;
    try {
      result = await creditVerifiedCoinPurchase({
        uid,
        key,
        packageId,
        pkg,
        paymentIntent,
        deviceMetadata,
        functionName: 'purchaseCoins',
      });
    } catch (grantErr) {
      const committedSnap = await ledgerRef.get().catch(() => null);
      if (committedSnap?.exists && committedSnap.data().userId === uid) {
        return committedSnap.data().result;
      }
      const refunded = await refundUncreditedCoinPurchase({
        stripe,
        uid,
        key,
        packageId,
        paymentIntent,
        reason: grantErr?.message || 'coin credit failed after 3ds',
      });
      throw new functions.https.HttpsError(
        refunded ? 'aborted' : 'internal',
        refunded
          ? 'Your payment was refunded because the coins could not be credited. Please try again.'
          : 'Your payment succeeded but the coins could not be credited. Support has been notified.'
      );
    }

    logEvent('purchase_coins_3ds_confirmed', { uid, packageId, newBalance: result.newBalance });
    return result;
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// SUBSCRIPTIONS — status / create / change tier / cancel
// ---------------------------------------------------------------
exports.getSubscriptionStatus = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const snap = await admin.firestore().collection('subscriptions').doc(uid).get();
    if (!snap.exists) return { success: true, active: false, tier: null, inGracePeriod: false, gracePeriodEndsAt: null, subscription: null };
    const sub = snap.data();
    const entitlement = resolveSubscriptionEntitlement(sub, Date.now());
    return {
      success: true,
      active: entitlement.active,
      tier: entitlement.tier,
      inGracePeriod: entitlement.inGracePeriod,
      gracePeriodEndsAt: entitlement.gracePeriodEndsAtMs ? new Date(entitlement.gracePeriodEndsAtMs).toISOString() : null,
      subscription: {
        ...sub,
        currentPeriodEnd: sub.currentPeriodEnd?.toDate?.()?.toISOString?.() || sub.currentPeriodEnd || null,
        gracePeriodEndsAt: sub.gracePeriodEndsAt?.toDate?.()?.toISOString?.() || (entitlement.gracePeriodEndsAtMs ? new Date(entitlement.gracePeriodEndsAtMs).toISOString() : null),
        createdAt: sub.createdAt?.toDate?.()?.toISOString?.() || null,
      },
    };
  } catch (err) { throw handleError(err); }
});

exports.changeSubscriptionTier = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.coin_purchases'))) {
      throw new functions.https.HttpsError('unavailable', 'Subscriptions are temporarily paused.');
    }
    await checkRateLimit(uid, 'changeSubscriptionTier', 5, 60000);
    const targetTier = String(data?.tier || '').trim();
    const tierCfg = SUBSCRIPTION_TIERS[targetTier];
    if (!tierCfg) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid subscription tier.');
    }
    const key = generateIdempotencyKey(data?.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(`sub_chg_${key}`);
    const prior = await existingIdempotentResult(ledgerRef, uid, 'changeSubscriptionTier');
    if (prior) return prior.result;

    const stripe = getStripe();
    if (!stripe) {
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
    }

    const subRef = admin.firestore().collection('subscriptions').doc(uid);
    const subSnap = await subRef.get();
    if (!subSnap.exists) {
      throw new functions.https.HttpsError('not-found', 'No subscription found to update.');
    }
    const subData = subSnap.data() || {};
    if (!subData.stripeSubscriptionId || ['canceled', 'inactive', 'ended', 'incomplete_expired'].includes(subData.status)) {
      throw new functions.https.HttpsError('failed-precondition', 'Only an active subscription can switch tiers.');
    }
    if (subData.tier === targetTier) {
      return { success: true, tier: targetTier, unchanged: true, stripeSubscriptionId: subData.stripeSubscriptionId };
    }

    const stripePricesRef = admin.firestore().collection('system').doc('stripe_prices');
    const priceKey = `${targetTier}_${tierCfg.priceUsdCents}`;
    const stripePricesSnap = await stripePricesRef.get().catch(() => null);
    let priceId = stripePricesSnap?.exists ? stripePricesSnap.data()?.[priceKey] : null;
    if (!priceId) {
      const price = await stripe.prices.create({
        unit_amount: tierCfg.priceUsdCents,
        currency: 'usd',
        recurring: { interval: 'month' },
        product_data: { name: `Arvdoul ${targetTier.charAt(0).toUpperCase() + targetTier.slice(1)}` },
      }, { idempotencyKey: `sub_chg_price_${priceKey}` });
      priceId = price.id;
      await stripePricesRef.set({ [priceKey]: priceId, updatedAt: serverTS() }, { merge: true }).catch(() => {});
    }

    const stripeSub = await stripe.subscriptions.retrieve(subData.stripeSubscriptionId);
    const firstItemId = stripeSub?.items?.data?.[0]?.id;
    if (!firstItemId) {
      throw new functions.https.HttpsError('failed-precondition', 'Stripe subscription item could not be resolved.');
    }

    const updatedSub = await stripe.subscriptions.update(subData.stripeSubscriptionId, {
      items: [{ id: firstItemId, price: priceId }],
      proration_behavior: 'create_prorations',
      cancel_at_period_end: false,
      metadata: { userId: uid, tier: targetTier },
    }, { idempotencyKey: `sub_chg_${key}` });

    const out = {
      success: true,
      previousTier: subData.tier || null,
      tier: targetTier,
      stripeSubscriptionId: subData.stripeSubscriptionId,
      coinsPerMonth: tierCfg.coinsPerMonth,
      status: updatedSub?.status || subData.status,
    };

    await admin.firestore().runTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) return;
      t.set(subRef, {
        tier: targetTier,
        coinsPerMonth: tierCfg.coinsPerMonth,
        cancelAtPeriodEnd: false,
        status: updatedSub?.status || subData.status,
        updatedAt: serverTS(),
      }, { merge: true });
      t.set(ledgerRef, {
        function: 'changeSubscriptionTier',
        userId: uid,
        result: out,
        processedAt: serverTS(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
    });

    await syncUserSubscriptionEntitlement(uid, {
      ...subData,
      status: updatedSub?.status || subData.status,
      tier: targetTier,
      currentPeriodEnd: updatedSub?.current_period_end
        ? new Date(Number(updatedSub.current_period_end) * 1000)
        : subData.currentPeriodEnd,
    });

    await writeNotification(uid, {
      type: 'subscription_updated',
      senderId: 'system',
      title: 'Subscription plan updated',
      message: `Your subscription is now on the ${targetTier.toUpperCase()} tier (${tierCfg.coinsPerMonth} coins/month on renewal).`,
      actionUrl: '/subscription',
      metadata: { previousTier: subData.tier || null, tier: targetTier },
    }).catch(() => {});

    return out;
  } catch (err) { throw handleError(err); }
});

/**
 * A Stripe subscription was created but its Firestore grant did not commit.
 * Stop future billing and refund the first paid invoice so the buyer is not
 * charged for a subscription the app never recorded.
 */
async function rollbackUncreditedSubscription({ stripe, uid, key, subscriptionId }) {
  const reconciliationRef = admin.firestore().collection('payment_reconciliation').doc(`sub_${key}`);
  const base = {
    type: 'subscription_uncredited',
    userId: uid,
    idempotencyKey: key,
    stripeSubscriptionId: subscriptionId,
    updatedAt: serverTS(),
  };
  // Record the rollback intent before touching Stripe. A retry of the same
  // idempotency key must never create a second subscription while this one is
  // being canceled/refunded.
  await reconciliationRef.set({ ...base, status: 'rollback_pending' }, { merge: true }).catch((writeErr) => {
    logger.error('Subscription rollback reconciliation write failed before rollback', {
      uid, key, error: writeErr?.message,
    });
  });
  let invoiceId = null;
  let refunded = false;
  let cancelError = null;
  let refundError = null;
  try {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    invoiceId = typeof sub.latest_invoice === 'string'
      ? sub.latest_invoice
      : (sub.latest_invoice?.id || null);
  } catch (retrieveErr) {
    cancelError = retrieveErr;
  }
  if (!cancelError) {
    try {
      await stripe.subscriptions.cancel(subscriptionId, { prorate: false, invoice_now: false });
    } catch (cancelErr) {
      cancelError = cancelErr;
    }
  }
  // Refund the first invoice even when cancellation failed: the buyer must not
  // keep paying for a subscription the app never recorded.
  if (invoiceId) {
    try {
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const paymentIntentId = typeof invoice?.payment_intent === 'string'
        ? invoice.payment_intent
        : (invoice?.payment_intent?.id || null);
      if (invoice?.status === 'paid' && Number(invoice.amount_paid || 0) > 0 && paymentIntentId) {
        await stripe.refunds.create({
          payment_intent: paymentIntentId,
          reason: 'requested_by_customer',
          metadata: { userId: uid, cause: 'subscription_credit_failed', idempotencyKey: key },
        }, { idempotencyKey: `sub_refund_${key}` });
        refunded = true;
      }
    } catch (refundErr) {
      refundError = refundErr;
    }
  }
  const failure = cancelError || refundError;
  if (failure) {
    logger.error('Subscription rollback failed; manual review required', {
      uid, key, subscriptionId, error: failure?.message,
      cancelError: cancelError?.message || null,
      refundError: refundError?.message || null,
    });
  }
  await reconciliationRef.set({
    ...base,
    status: failure ? 'rollback_failed' : 'rolled_back',
    invoiceId,
    refunded,
    ...(failure ? { error: String(failure?.message || '').slice(0, 500) } : {}),
  }, { merge: true }).catch((writeErr) => {
    logger.error('Subscription reconciliation write failed', { uid, key, error: writeErr?.message });
  });
}

exports.createSubscription = functions.https.onCall(callableOptions(), async (data, context) => {
  let subscriptionKey = null, subscriptionUid = null, createdStripeSubscriptionId = null, stripeForRollback = null;
  try {
    const uid = subscriptionUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.coin_purchases'))) {
      throw new functions.https.HttpsError('unavailable', 'Subscriptions are temporarily paused.');
    }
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
    subscriptionKey = key;
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, uid, 'createSubscription');
    if (prior) {
      if (prior.data?.tier && prior.data.tier !== tier) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'This idempotency key was already used for a different subscription tier.'
        );
      }
      return prior.result;
    }
    // A rolled-back/refunded subscription attempt must never be replayed under
    // the same key (Stripe idempotency keys expire, so a later retry could
    // create a second, real subscription).
    const subscriptionReconciliationSnap = await admin.firestore()
      .collection('payment_reconciliation').doc(`sub_${key}`).get();
    if (subscriptionReconciliationSnap.exists) {
      const status = subscriptionReconciliationSnap.data()?.status;
      throw new functions.https.HttpsError(
        'failed-precondition',
        status === 'rollback_failed'
          ? 'This subscription attempt is under manual review. Support has been notified.'
          : 'This subscription attempt was rolled back. Please start a new subscription.'
      );
    }
    // Stripe retries must reuse the same keys, or a transient failure creates a
    // second price/subscription that bills invisibly.
    const priceRequestOptions = { idempotencyKey: `sub_price_${key}` };
    const subscriptionRequestOptions = { idempotencyKey: `sub_create_${key}` };

    // One live subscription per user. Check before creating a Stripe Price so a
    // retry cannot leave an orphaned price, and a second tap cannot create a
    // second Stripe subscription that bills invisibly.
    const existingSubSnap = await admin.firestore().collection('subscriptions').doc(uid).get();
    const existingStatus = existingSubSnap.exists ? existingSubSnap.data().status : null;
    // Any live Stripe subscription still bills. Only a canceled/ended one may
    // be replaced; otherwise a past-due user could start a second subscription
    // and be charged twice.
    if (existingSubSnap.exists && !['canceled', 'inactive', 'ended', 'incomplete_expired'].includes(existingStatus)) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `You already have an active subscription (${existingStatus || 'live'} ${existingSubSnap.data().tier || ''}). Cancel it before starting a new one.`
      );
    }

    // Serialize subscription creation per account. Two concurrent requests
    // with different idempotency keys would otherwise both pass the duplicate
    // check, create two Stripe subscriptions and grant two first-month coin
    // lots. The lock is short-lived and self-heals after ten minutes.
    const lockRef = admin.firestore().collection('subscription_locks').doc(uid);
    const lockPayload = { userId: uid, idempotencyKey: key, createdAt: serverTS() };
    try {
      await lockRef.create(lockPayload);
    } catch (lockErr) {
      if (lockErr?.code !== 6 && !/already exists/i.test(lockErr?.message || '')) throw lockErr;
      const existingLock = await lockRef.get();
      const startedAt = existingLock.data()?.createdAt?.toMillis?.() || 0;
      if (Date.now() - startedAt < 10 * 60 * 1000) {
        throw new functions.https.HttpsError('aborted', 'A subscription is already being created for this account.');
      }
      await lockRef.delete();
      await lockRef.create(lockPayload);
    }

    try {
    // Reuse cached Stripe Price per tier/amount so repeated checkouts do not
    // pollute the Stripe catalog with duplicate Price objects.
    const stripePricesRef = admin.firestore().collection('system').doc('stripe_prices');
    const priceKey = `${tier}_${tierCfg.priceUsdCents}`;
    const stripePricesSnap = await stripePricesRef.get().catch(() => null);
    let priceId = stripePricesSnap?.exists ? stripePricesSnap.data()?.[priceKey] : null;
    if (!priceId) {
      const price = await stripe.prices.create({
        unit_amount: tierCfg.priceUsdCents,
        currency: 'usd',
        recurring: { interval: 'month' },
        product_data: { name: `Arvdoul ${tier.charAt(0).toUpperCase() + tier.slice(1)}` },
      }, priceRequestOptions);
      priceId = price.id;
      await stripePricesRef.set({ [priceKey]: priceId, updatedAt: serverTS() }, { merge: true }).catch(() => {});
    }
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
    const sub = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: priceId }],
      payment_behavior: 'error_if_incomplete',
      metadata: { userId: uid, tier },
    }, subscriptionRequestOptions);
    if (sub?.id) {
      // Arm rollback before the status check: an `incomplete` subscription is
      // still a real Stripe object and must be canceled, not orphaned.
      createdStripeSubscriptionId = sub.id;
      stripeForRollback = stripe;
    }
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
        assertIdempotencyScope(ledgerSnap.data(), 'createSubscription');
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      const subRef = admin.firestore().collection('subscriptions').doc(uid);

      // A trial has no payment, so it must not receive the paid monthly grant.
      // Stripe's `error_if_incomplete` guarantees an `active` first invoice was
      // actually charged; a later trial-to-paid invoice is handled by the
      // `invoice.payment_succeeded` webhook.
      const firstMonthPaid = sub.status === 'active';
      if (firstMonthPaid) {
        // Credit first month coins FIRST (same double-entry path as purchases).
        // `creditSubscriptionCoins` reads `users/{uid}`; a `t.set()` before that
        // read would violate Firestore's read-before-write rule and throw, so the
        // read must precede the subscription-doc write.
        await creditSubscriptionCoins(t, {
          userId: uid, tier, coinsPerMonth: tierCfg.coinsPerMonth, idempotencyKey: `${key}_first`,
          grossPurchaseMinor: tierCfg.priceUsdCents, invoiceId: latestInvoiceId,
        });
      }

      const periodEnd = Number(sub.current_period_end || 0);
      t.set(subRef, {
        userId: uid, tier, status: sub.status === 'trialing' ? 'trialing' : 'active',
        cancelAtPeriodEnd: false,
        coinsPerMonth: tierCfg.coinsPerMonth,
        latestInvoice: latestInvoiceId,
        currentPeriodEnd: periodEnd
          ? new Date(periodEnd * 1000)
          : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        stripeSubscriptionId, createdAt: serverTS(), updatedAt: serverTS(),
      });

      if (firstMonthPaid && latestInvoiceId) {
        const eligibleNetMinor = computeAllocationEligibleNetMinor(tierCfg.priceUsdCents);
        // 100% of coin backing placed into coin_allocations stays deferred until coin spend.
        const allocatedCoinLiabilityMinor = tierCfg.coinsPerMonth > 0 ? eligibleNetMinor : 0;
        const subEcon = computeCashEconomics({
          grossUsdCents: tierCfg.priceUsdCents,
          coinsLiabilityCents: allocatedCoinLiabilityMinor,
        });
        t.set(admin.firestore().collection('platform_revenue').doc(`invoice_${latestInvoiceId}`), {
          type: 'subscription_invoice',
          accountingCategory: 'recognized_subscription_margin',
          userId: uid,
          tier,
          invoiceId: latestInvoiceId,
          subscriptionId: stripeSubscriptionId,
          grossCents: tierCfg.priceUsdCents,
          stripeFeeCents: subEcon.stripeFeeCents,
          reserveCents: subEcon.reserveCents,
          coinLiabilityCents: allocatedCoinLiabilityMinor,
          allocatedCoinLiabilityMinor,
          recognizedGrossCents: Math.max(0, subEcon.netProfitCents),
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
        function: 'createSubscription', userId: uid, tier, result: resultData,
        processedAt: serverTS(), expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });

    await syncUserSubscriptionEntitlement(uid, {
      status: sub.status === 'trialing' ? 'trialing' : 'active',
      tier,
      cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
      currentPeriodEnd: sub.current_period_end
        ? new Date(Number(sub.current_period_end) * 1000)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    logEvent('subscription_created', { uid, tier });
    return result;
    } finally {
      await lockRef.delete().catch((lockErr) => {
        logger.warn('Subscription lock cleanup failed', { uid, error: lockErr?.message });
      });
    }
  } catch (err) {
    if (subscriptionKey) {
      let committedSnap;
      try {
        committedSnap = await admin.firestore().collection('idempotency_ledger').doc(subscriptionKey).get();
      } catch (readErr) {
        // Unknown outcome: never cancel/refund a subscription whose grant may
        // already be committed. Leave it for reconciliation.
        logger.error('Subscription outcome unknown after error', {
          uid: subscriptionUid, key: subscriptionKey, error: readErr?.message,
        });
        throw handleError(err);
      }
      if (committedSnap.exists) {
        if (committedSnap.data().userId !== subscriptionUid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return committedSnap.data().result;
      }
      if (createdStripeSubscriptionId && stripeForRollback) {
        await rollbackUncreditedSubscription({
          stripe: stripeForRollback,
          uid: subscriptionUid,
          key: subscriptionKey,
          subscriptionId: createdStripeSubscriptionId,
        });
      }
    }
    throw handleError(err);
  }
});

exports.cancelSubscription = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const key = generateIdempotencyKey(data.idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, uid, 'cancelSubscription');
    if (prior) return prior.result;

    // Read the subscription + schedule cancel_at_period_end in Stripe BEFORE the
    // transaction so a Firestore conflict retry never fires duplicate Stripe calls.
    const subRef = admin.firestore().collection('subscriptions').doc(uid);
    const subSnap = await subRef.get();
    if (!subSnap.exists) throw new functions.https.HttpsError('not-found', 'No active subscription.');
    const stripeSubscriptionId = subSnap.data().stripeSubscriptionId;
    const cancelPatch = { cancelAtPeriodEnd: true };
    const stillInPeriod = (periodEnd) => Boolean(
      periodEnd && !Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now()
    );
    const stripe = getStripe();
    if (stripeSubscriptionId) {
      if (!stripe) {
        throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured; the subscription cannot be canceled.');
      }
      try {
        await stripe.subscriptions.update(stripeSubscriptionId, { cancel_at_period_end: true });
      } catch (stripeErr) {
        // Do not report a cancellation Stripe did not accept: the next invoice
        // would still bill the user.
        logEvent('stripe_cancel_failed', { uid, error: stripeErr.message });
        throw new functions.https.HttpsError(
          'unavailable',
          'The payment provider could not cancel the subscription. Please retry.'
        );
      }
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'cancelSubscription');
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }
      const freshSub = await t.get(subRef);
      if (!freshSub.exists) throw new functions.https.HttpsError('not-found', 'No active subscription.');
      const subData = freshSub.data() || {};
      const periodEnd = subData.currentPeriodEnd?.toDate?.() || (subData.currentPeriodEnd ? new Date(subData.currentPeriodEnd) : null);
      // Keep status `'active'` while `cancelAtPeriodEnd: true` until the billing
      // period expires and Stripe's `customer.subscription.deleted` webhook sets
      // `status: 'canceled'`.
      const nextStatus = (subData.status === 'active' || subData.status === 'trialing') && stillInPeriod(periodEnd)
        ? subData.status
        : 'canceled';
      t.update(subRef, {
        status: nextStatus,
        ...cancelPatch,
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
    await syncUserSubscriptionEntitlement(uid, {
      ...(subSnap.data() || {}),
      status: result.status,
      cancelAtPeriodEnd: true,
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

exports.getPayoutSettings = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const snap = await admin.firestore().collection('payout_settings').doc(uid).get();
    return { success: true, settings: snap.exists ? snap.data() : null };
  } catch (err) { throw handleError(err); }
});

exports.createPayoutAccount = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { countryCode = 'US', returnUrl } = data || {};
    await checkRateLimit(uid, 'createPayoutAccount', 5, 60000);

    const jurisdiction = validatePayoutJurisdiction(countryCode);
    if (!jurisdiction.allowed) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `${jurisdiction.reason} ${jurisdiction.guidance}`.trim()
      );
    }

    const stripe = getStripe();
    if (!stripe) throw new functions.https.HttpsError('failed-precondition', 'Payouts are not configured yet.');

    const payoutSettingsRef = admin.firestore().collection('payout_settings').doc(uid);
    const [userSnap, settingsSnap] = await Promise.all([
      admin.firestore().collection('users').doc(uid).get(),
      payoutSettingsRef.get(),
    ]);
    if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
    if (!getCreatorCapabilities(userSnap.data()).canWithdraw) {
      throw new functions.https.HttpsError('failed-precondition', 'Withdrawals are not unlocked for this account yet.');
    }

    const existingSettings = settingsSnap.exists ? (settingsSnap.data() || {}) : {};
    let accountId = existingSettings.stripeAccountId || null;
    if (!accountId) {
      const account = await stripe.accounts.create({
        type: 'express',
        country: jurisdiction.code,
        email: await getUserEmail(uid),
        capabilities: { transfers: { requested: true } },
        metadata: { userId: uid, countryCode: jurisdiction.code },
      }, { idempotencyKey: `payout_account_${uid}` });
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
      countryCode: jurisdiction.code,
      payoutCurrency: jurisdiction.currency,
      railsLabel: jurisdiction.railsLabel,
      status: existingSettings.status === 'ready' ? 'ready' : 'onboarding',
      onboardingUrl: link.url,
      updatedAt: serverTS(),
    }, { merge: true });
    // Keep the private pointer in step for older readers; payout_settings
    // remains the canonical onboarding record.
    await admin.firestore().collection('users_private').doc(uid).set(
      { stripeAccountId: accountId },
      { merge: true }
    );

    logEvent('payout_account_created', {
      uid,
      accountId,
      countryCode: jurisdiction.code,
      reused: Boolean(existingSettings.stripeAccountId),
    });
    return {
      success: true,
      onboardingUrl: link.url,
      accountId,
      countryCode: jurisdiction.code,
      payoutCurrency: jurisdiction.currency,
    };
  } catch (err) { throw handleError(err); }
});

// ---------------------------------------------------------------
// ADS — serve the highest-priority active ad for a placement,
// and reward coins for completed ad views (idempotent).
// ---------------------------------------------------------------
exports.getAd = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { placement, context: adContext = {} } = data || {};
    if (!placement) throw new functions.https.HttpsError('invalid-argument', 'placement is required.');
    await checkRateLimit(uid, 'getAd', 30, 60000);

    const now = new Date();
    const hiddenAdvertisers = await readMutualBlockIds(uid).catch(() => new Set());
    const deliverable = (ad, requiredPlacement = null) => {
      if (!ad || ad.active !== true) return false;
      if (requiredPlacement && !(Array.isArray(ad.placements) && ad.placements.includes(requiredPlacement))) return false;
      if (ad.advertiserId && hiddenAdvertisers.has(ad.advertiserId)) return false;
      const started = !ad.startDate?.toDate || ad.startDate.toDate() <= now;
      const notEnded = !ad.endDate?.toDate || ad.endDate.toDate() >= now;
      if (!started || !notEnded) return false;
      const budget = Number(ad.budgetCents || 0);
      const spent = Number(ad.spentCents || 0);
      if (budget > 0 && spent >= budget) return false;
      const dailyBudget = Number(ad.dailyBudgetCents || 0);
      const dailySpent = Number(ad.dailySpentCents || 0);
      if (dailyBudget > 0 && dailySpent >= dailyBudget) return false;
      return true;
    };
    const requestedAdId = typeof adContext?.adId === 'string' ? adContext.adId.trim() : '';
    if (requestedAdId) {
      const adSnap = await admin.firestore().collection('ads').doc(requestedAdId).get();
      if (adSnap.exists) {
        const specific = { id: adSnap.id, ...adSnap.data() };
        if (deliverable(specific, placement)) {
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
      .filter((a) => deliverable(a, placement));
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

exports.watchAd = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    const { placement, adId, watchDurationSeconds, idempotencyKey } = data || {};
    if (!adId || !placement) throw new functions.https.HttpsError('invalid-argument', 'adId and placement are required.');
    const seconds = Number(watchDurationSeconds);
    if (!Number.isFinite(seconds) || seconds < 5) {
      throw new functions.https.HttpsError('invalid-argument', 'watchDurationSeconds must be >= 5.');
    }
    await checkRateLimit(uid, 'watchAd', 20, 60000);

    const adSnap = await admin.firestore().collection('ads').doc(adId).get();
    const ad = adSnap.exists ? adSnap.data() : null;
    const now = new Date();
    const started = !ad?.startDate?.toDate || ad.startDate.toDate() <= now;
    const notEnded = !ad?.endDate?.toDate || ad.endDate.toDate() >= now;
    if (!ad || ad.active !== true || !started || !notEnded) {
      throw new functions.https.HttpsError('not-found', 'Ad campaign not found or inactive.');
    }

    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    // A retry of the same claim must not consume the daily ad budget again.
    const prior = await ledgerRef.get();
    if (prior.exists) {
      if (prior.data().userId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      assertIdempotencyScope(prior.data(), 'watchAd');
      return prior.data().result;
    }
    await enforceDailyLimit(uid, 1, 'ad', MAX_ADS_PER_USER_PER_DAY);

    const maxWatchSeconds = Math.max(
      5,
      Math.min(120, Number(ad.durationSeconds || ad.duration || 0) || 120)
    );
    const verifiedWatchSeconds = Math.min(seconds, maxWatchSeconds);

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'watchAd');
        if (ledgerSnap.data().userId !== uid) {
          throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
        }
        return ledgerSnap.data().result;
      }

      // A rewarded view is not a delivery charge. `recordAdDeliveryEvent` is
      // the only writer that prices an event and debits the advertiser's
      // prepaid account in one transaction; incrementing `spentCents` here
      // billed a campaign without moving the balance it is supposed to use.
      const impRef = admin.firestore().collection('ad_impressions').doc();
      t.set(impRef, {
        userId: uid,
        adId,
        placement,
        watchDurationSeconds: verifiedWatchSeconds,
        // Ad impressions never mint coins or award XP.
        rewardCoins: 0,
        xpAwarded: 0,
        createdAt: serverTS(),
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
      const resultData = { success: true, coinsAdded: 0, rewardCoins: 0, xpAwarded: 0, rewardType: 'none' };
      t.set(ledgerRef, {
        function: 'watchAd',
        userId: uid,
        result: resultData,
        processedAt: serverTS(),
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      return resultData;
    });

    return result;
  } catch (err) { throw handleError(err); }
});

exports.processVideoEvent = functions.https.onCall(callableOptions(), async (data, context) => {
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
exports.purchaseMarketplaceItem = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.marketplace'))) {
      throw new functions.https.HttpsError('unavailable', 'Marketplace coin purchases are temporarily paused for financial review.');
    }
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
        assertIdempotencyScope(ledgerSnap.data(), 'purchaseMarketplaceItem');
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
      if (product.isDeleted === true || product.status === 'deleted' || product.isActive === false) {
        throw new functions.https.HttpsError('failed-precondition', 'This product listing is no longer available.');
      }
      if ((product.stock || 0) <= 0) {
        throw new functions.https.HttpsError('failed-precondition', 'This item is currently out of stock.');
      }

      const price = Number(product.priceCoins) || 0;
      if (!Number.isInteger(price) || price <= 0 || price > MAX_COIN_OPERATION) {
        throw new functions.https.HttpsError('invalid-argument', 'Product has no valid coin price.');
      }

      const sellerId = product.creatorId || null;
      if (!sellerId) throw new functions.https.HttpsError('failed-precondition', 'This listing has no seller and cannot be purchased.');
      if (sellerId === uid) throw new functions.https.HttpsError('invalid-argument', 'You cannot purchase your own listing.');

      const userRef = db.collection('users').doc(uid);
      const userSnap = await t.get(userRef);
      if (!userSnap.exists) throw new functions.https.HttpsError('not-found', 'User not found.');
      const sellerRef = db.collection('users').doc(sellerId);
      const sellerSnap = await t.get(sellerRef);
      if (!sellerSnap.exists) throw new functions.https.HttpsError('failed-precondition', 'The seller account is unavailable.');
      // A marketplace sale is a coin transfer to the seller: the same block and
      // gift-policy gate as every gift/tip path applies.
      await assertGiftPolicyAllowed(sellerId, uid, {
        transaction: t,
        recipientData: sellerSnap.data(),
      });

      const spend = await spendPurchasedCoins(t, {
        uid,
        coinUnits: price,
        sourceType: 'marketplace_purchase',
        sourceId: key,
        idempotencyKey: key,
        metadata: { productId, productTitle: product.title || '' },
      });
      const earning = creditCreatorEarnings(t, {
        creatorUid: sellerId,
        valueMinor: spend.valueMinor,
        currency: spend.currency,
        sourceType: 'marketplace_sale',
        sourceId: key,
        metadata: { productId, productTitle: product.title || '' },
      });
      const newBalance = spend.newBalance;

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
        amountPaidMinor: earning.eligibleValueMinor,
        sellerEarningsMinor: earning.creatorShareMinor,
        currency: earning.currency,
        downloadUrl: product.downloadUrl || null,
        status: 'Completed',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      t.set(orderRef, orderData);

      const resultData = {
        success: true,
        order: { id: orderRef.id, ...orderData, purchasedAt: new Date().toISOString() },
        newBalance,
        transactionId: spend.transactionId,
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
exports.sendLiveGift = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
      throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
    }
    const { streamId, giftType, idempotencyKey } = data || {};
    if (!streamId || typeof streamId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
    }
    if (!giftType || typeof giftType !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'giftType is required.');
    }

    // Price comes ONLY from the shared table — a client cannot name the cost.
    const giftValue = DEFAULT_GIFT_TYPES[giftType];
    if (!Number.isInteger(giftValue) || giftValue <= 0 || giftValue > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }

    await checkRateLimit(senderUid, 'sendLiveGift', 30, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, senderUid, 'sendLiveGift');
    if (prior) return prior.result;
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);

    // Fraud gate runs before the transaction (the helper opens its own
    // transaction, and Firestore does not allow nested transactions).
    const streamPre = await admin.firestore().collection('live_streams').doc(streamId).get();
    if (streamPre.exists && streamPre.data().userId) {
      await checkMutualTransfer(senderUid, streamPre.data().userId, giftValue);
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'sendLiveGift');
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

      const recipientRef = admin.firestore().collection('users').doc(recipientUid);
      const recipientSnap = await t.get(recipientRef);
      if (!recipientSnap.exists) throw new functions.https.HttpsError('not-found', 'Streamer not found.');
      await assertGiftPolicyAllowed(recipientUid, senderUid, {
        recipientData: recipientSnap.data(),
        transaction: t,
      });

      t.update(streamRef, {
        'stats.totalGifts': admin.firestore.FieldValue.increment(1),
        'stats.coinsEarned': admin.firestore.FieldValue.increment(giftValue),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const giftRef = admin.firestore().collection('live_gifts').doc();
      const liveGiftTS = admin.firestore.FieldValue.serverTimestamp();
      const settlement = await settlePurchasedGift(t, {
        senderUid,
        recipientUid,
        coinUnits: giftValue,
        sourceType: 'live_gift',
        sourceId: giftRef.id,
        idempotencyKey: key,
        metadata: { streamId, giftType },
      });
      t.set(giftRef, {
        streamId,
        senderId: senderUid,
        recipientId: recipientUid,
        giftType,
        coinValue: giftValue,
        coinUnits: giftValue,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        creatorShareRate: settlement.creatorShareRate,
        rateVersion: settlement.rateVersion,
        financialStatus: 'settled',
        idempotencyKey: key,
        createdAt: liveGiftTS,
      });

      const resultData = {
        success: true,
        newBalance: settlement.newBalance,
        giftId: giftRef.id,
        recipientId: recipientUid,
        coinValue: giftValue,
        creatorEarningsMinor: settlement.creatorShareMinor,
        currency: settlement.currency,
      };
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
      const destination = `/live?stream=${encodeURIComponent(streamId)}`;
      await Promise.allSettled([
        enqueuePush(result.recipientId, {
          title: 'New live gift!',
          body: `You received a ${giftType} gift worth ${giftValue} coins`,
          type: 'gift_received',
          clickAction: destination,
          data: { from: senderUid, streamId, giftType },
        }),
        writeNotification(result.recipientId, {
          id: `gift_live_${result.giftId}_${result.recipientId}`,
          type: 'gift_received',
          title: 'Live gift received',
          message: `You received a ${giftType} gift worth ${giftValue} coins`,
          senderId: senderUid,
          actionUrl: destination,
          metadata: { streamId, giftType, coins: giftValue },
        }),
      ]);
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

exports.sendLiveTip = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
      throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
    }
    const { streamId, amount, idempotencyKey } = data || {};
    if (!streamId || typeof streamId !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'streamId is required.');
    }
    if (!Number.isInteger(amount) || amount < LIVE_TIP_MIN || amount > LIVE_TIP_MAX) {
      throw new functions.https.HttpsError('invalid-argument', `amount must be an integer between ${LIVE_TIP_MIN} and ${LIVE_TIP_MAX}.`);
    }

    await checkRateLimit(senderUid, 'sendLiveTip', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const ledgerRef = admin.firestore().collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, senderUid, 'sendLiveTip');
    if (prior) return prior.result;
    await enforceDailyLimit(senderUid, amount, 'tipSent', 50000);
    await checkNewAccountAbuse(senderUid, amount);

    // Fraud gate before the transaction (nested transactions are invalid).
    const streamPre = await admin.firestore().collection('live_streams').doc(streamId).get();
    if (streamPre.exists && streamPre.data().userId) {
      await checkMutualTransfer(senderUid, streamPre.data().userId, amount);
    }

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'sendLiveTip');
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

      const recipientRef = admin.firestore().collection('users').doc(recipientUid);
      const recipientSnap = await t.get(recipientRef);
      if (!recipientSnap.exists) throw new functions.https.HttpsError('not-found', 'Streamer not found.');
      await assertGiftPolicyAllowed(recipientUid, senderUid, {
        recipientData: recipientSnap.data(),
        transaction: t,
      });

      t.update(streamRef, {
        'stats.totalTips': admin.firestore.FieldValue.increment(1),
        'stats.coinsEarned': admin.firestore.FieldValue.increment(amount),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const tipRef = admin.firestore().collection('live_tips').doc();
      const liveTipTS = admin.firestore.FieldValue.serverTimestamp();
      const settlement = await settlePurchasedGift(t, {
        senderUid,
        recipientUid,
        coinUnits: amount,
        sourceType: 'live_tip',
        sourceId: tipRef.id,
        idempotencyKey: key,
        metadata: { streamId },
      });
      t.set(tipRef, {
        streamId,
        senderId: senderUid,
        recipientId: recipientUid,
        amount,
        coinUnits: amount,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        creatorShareRate: settlement.creatorShareRate,
        rateVersion: settlement.rateVersion,
        financialStatus: 'settled',
        idempotencyKey: key,
        createdAt: liveTipTS,
      });

      const resultData = {
        success: true,
        newBalance: settlement.newBalance,
        tipId: tipRef.id,
        recipientId: recipientUid,
        amount,
        creatorEarningsMinor: settlement.creatorShareMinor,
        currency: settlement.currency,
      };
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
      const destination = `/live?stream=${encodeURIComponent(streamId)}`;
      await Promise.allSettled([
        enqueuePush(result.recipientId, {
          title: 'You received a tip!',
          body: `You received a ${amount} coin tip`,
          type: 'tip_received',
          clickAction: destination,
          data: { from: senderUid, streamId, amount },
        }),
        writeNotification(result.recipientId, {
          type: 'tip',
          title: 'Live tip received',
          message: `You received a ${amount} coin tip`,
          senderId: senderUid,
          actionUrl: destination,
          metadata: { streamId, amount },
        }),
      ]);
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
  const [b1, b2, r1, r2] = await Promise.all([
    db.collection('blocks').where('blockerId', '==', uidA).where('blockedId', '==', uidB).limit(1).get(),
    db.collection('blocks').where('blockerId', '==', uidB).where('blockedId', '==', uidA).limit(1).get(),
    db.collection('restricts').where('restricterId', '==', uidA).where('restrictedId', '==', uidB).limit(1).get(),
    db.collection('restricts').where('restricterId', '==', uidB).where('restrictedId', '==', uidA).limit(1).get(),
  ]);
  return !b1.empty || !b2.empty || !r1.empty || !r2.empty;
}

async function satisfiesVibePolicyScope(ownerId, viewerId, scope, storyData = {}) {
  if (!ownerId || !viewerId) return false;
  if (ownerId === viewerId) return true;
  const s = String(scope || 'everyone').toLowerCase();
  if (s === 'nobody' || s === 'private') return false;
  if (s === 'everyone' || s === 'public') {
    const db = admin.firestore();
    const [ownerSnap, followSnap] = await Promise.all([
      db.collection('users').doc(ownerId).get().catch(() => null),
      db.collection('follows')
        .where('followerId', '==', viewerId)
        .where('followingId', '==', ownerId)
        .limit(1)
        .get()
        .catch(() => ({ empty: true })),
    ]);
    // A private account's content is follower-only even when the stored
    // audience says public. A missing/unreadable owner fails closed.
    if (!ownerSnap?.exists) return false;
    return ownerSnap.data()?.isPrivate !== true || !followSnap.empty;
  }
  if (s === 'selected') {
    return Array.isArray(storyData.selectedUserIds) && storyData.selectedUserIds.includes(viewerId);
  }
  const db = admin.firestore();
  const hasFollow = async (followerId, followingId) => {
    const snap = await db.collection('follows')
      .where('followerId', '==', followerId)
      .where('followingId', '==', followingId)
      .limit(1)
      .get();
    return !snap.empty;
  };
  if (s === 'followers') {
    return hasFollow(viewerId, ownerId);
  }
  if (s === 'connections') {
    const [f1, f2] = await Promise.all([hasFollow(viewerId, ownerId), hasFollow(ownerId, viewerId)]);
    return f1 && f2;
  }
  if (s === 'close_circle') {
    const cc = await db.doc(`users/${ownerId}/close_circle/${viewerId}`).get();
    return cc.exists;
  }
  return false;
}

exports.sendVibeGift = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const senderUid = getUserIdFromContext(context);
    if (!(await isFlagEnabled('monetization.gifts_and_tips'))) {
      throw new functions.https.HttpsError('unavailable', 'Creator gifts and tips are temporarily paused for financial review.');
    }
    const { vibeId, giftType, idempotencyKey } = data || {};
    if (!vibeId || typeof vibeId !== 'string' || !giftType || typeof giftType !== 'string') {
      throw new functions.https.HttpsError('invalid-argument', 'vibeId and giftType are required.');
    }

    // Price only from the shared GIFT_VALUES table, exactly like sendGift.
    const giftValue = DEFAULT_GIFT_TYPES[giftType];
    if (!Number.isInteger(giftValue) || giftValue <= 0 || giftValue > MAX_COIN_OPERATION) {
      throw new functions.https.HttpsError('invalid-argument', `Unknown gift type: ${giftType}`);
    }

    await checkRateLimit(senderUid, 'sendVibeGift', 10, 60000);
    const key = generateIdempotencyKey(idempotencyKey);
    const db = admin.firestore();
    const ledgerRef = db.collection('idempotency_ledger').doc(key);
    const prior = await existingIdempotentResult(ledgerRef, senderUid, 'sendVibeGift');
    if (prior) return prior.result;
    await enforceDailyLimit(senderUid, giftValue, 'giftSent', 50000);
    await checkNewAccountAbuse(senderUid, giftValue);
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

    const result = await createFirestoreTransaction(async (t) => {
      const ledgerSnap = await t.get(ledgerRef);
      if (ledgerSnap.exists) {
        assertIdempotencyScope(ledgerSnap.data(), 'sendVibeGift');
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

      t.update(storyRef, {
        'stats.gifts': admin.firestore.FieldValue.increment(1),
        'stats.giftCoins': admin.firestore.FieldValue.increment(giftValue),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      const giftRecordRef = storyRef.collection('gifts').doc();
      const senderData = senderSnap.data() || {};
      const vibeGiftTS = admin.firestore.FieldValue.serverTimestamp();
      const giftTxRef = db.collection('gift_transactions').doc();
      const settlement = await settlePurchasedGift(t, {
        senderUid,
        recipientUid: creatorUid,
        coinUnits: giftValue,
        sourceType: 'vibe_gift',
        sourceId: giftTxRef.id,
        idempotencyKey: key,
        metadata: { vibeId, giftType },
      });
      t.set(giftRecordRef, {
        senderId: senderUid,
        senderName: senderData.displayName || senderData.username || null,
        senderAvatar: senderData.photoURL || null,
        recipientId: creatorUid,
        vibeId,
        giftType,
        coins: giftValue,
        coinUnits: giftValue,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        creatorShareRate: settlement.creatorShareRate,
        rateVersion: settlement.rateVersion,
        financialStatus: 'settled',
        idempotencyKey: key,
        createdAt: vibeGiftTS,
      });

      t.set(giftTxRef, {
        senderId: senderUid,
        receiverId: creatorUid,
        storyId: vibeId,
        vibeId,
        giftContext: 'vibe',
        giftType,
        value: giftValue,
        coinUnits: giftValue,
        allocatedValueMinor: settlement.eligibleValueMinor,
        creatorEarningsMinor: settlement.creatorShareMinor,
        platformRevenueMinor: settlement.platformShareMinor,
        currency: settlement.currency,
        creatorShareRate: settlement.creatorShareRate,
        rateVersion: settlement.rateVersion,
        financialStatus: 'settled',
        createdAt: vibeGiftTS,
        idempotencyKey: key,
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      const resultData = {
        success: true,
        newBalance: settlement.newBalance,
        giftTxId: giftTxRef.id,
        giftId: giftRecordRef.id,
        receiverId: creatorUid,
        vibeId,
        giftType,
        coinValue: giftValue,
        creatorEarningsMinor: settlement.creatorShareMinor,
        currency: settlement.currency,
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
          id: `gift_vibe_${result.giftId || vibeId}_${result.receiverId}`,
          type: 'gift_received',
          title: 'Vibe gift received',
          message: `${senderName} sent a ${giftType} gift (${giftValue} coins) on your Vibe.`,
          senderId: senderUid,
          senderName,
          actionUrl: `/stories?vibeId=${vibeId}`,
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
exports.createAffiliateLink = functions.https.onCall(callableOptions(), async (data, context) => {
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

exports.createPromoCode = functions.https.onCall(callableOptions(), async (data, context) => {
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

exports.listCreatorAffiliateAssets = functions.https.onCall(callableOptions(), async (data, context) => {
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

exports.trackAffiliateConversion = functions.https.onCall(callableOptions(), async (data, context) => {
  try {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'trackAffiliateConversion', 60, 60000);

    const { linkId, eventType = 'click' } = data || {};
    if (typeof linkId !== 'string' || !linkId.trim() || !['click', 'conversion'].includes(eventType)) {
      throw new functions.https.HttpsError('invalid-argument', 'Valid linkId and eventType required.');
    }
    const cleanLinkId = linkId.trim().slice(0, 128);
    const db = admin.firestore();
    const linkRef = db.collection('affiliate_links').doc(cleanLinkId);
    const dateKey = new Date().toISOString().slice(0, 10);
    const eventDocId = `${uid}_${cleanLinkId.replace(/[^A-Za-z0-9_-]/g, '_')}_${eventType}_${dateKey}`.slice(0, 180);
    const eventRef = db.collection('affiliate_events').doc(eventDocId);

    const outcome = await createFirestoreTransaction(async (t) => {
      const [snap, eventSnap] = await Promise.all([t.get(linkRef), t.get(eventRef)]);
      if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Affiliate link not found.');
      const linkData = snap.data() || {};
      if (linkData.isActive === false || linkData.isDeleted === true) {
        throw new functions.https.HttpsError('failed-precondition', 'Affiliate link is inactive.');
      }
      if (linkData.creatorId && linkData.creatorId === uid) {
        throw new functions.https.HttpsError('permission-denied', 'Cannot track affiliate events on your own link.');
      }
      if (eventSnap.exists) {
        return { recorded: false };
      }
      t.set(eventRef, {
        linkId: cleanLinkId,
        creatorId: linkData.creatorId || null,
        viewerId: uid,
        eventType,
        dateKey,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
      t.update(linkRef, {
        [eventType === 'conversion' ? 'conversions' : 'clicks']: admin.firestore.FieldValue.increment(1),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return { recorded: true };
    });

    return { success: true, linkId: cleanLinkId, eventType, deduplicated: !outcome.recorded };
  } catch (err) { throw handleError(err); }
});

// Shared internals exposed to sibling modules (admin.js) so the money-path
// helpers exist exactly once: the single configured Stripe client and the
// double-entry ledger writer. Not deployed as callables.
module.exports.getMonetizationStripe = () => getStripe();
module.exports.createLedgerEntry = createLedgerEntry;
