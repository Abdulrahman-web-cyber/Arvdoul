// functions/withdrawalSettlement.js — the single settlement path for creator
// withdrawal requests.
//
// A withdrawal moves real money (Stripe payout) and mutates balances, so the
// logic must exist exactly once. Before this module the HTTPS worker
// (`processWithdrawal`) held the only implementation, which meant the admin
// console had to either duplicate the money logic or write the status straight
// to Firestore. It did the latter, which minted a "completed" payout without a
// payout ever being sent and without debiting the creator's locked coins.
//
// Both entry points now call `settleWithdrawal`:
//   * `processWithdrawal` (secret-authenticated HTTPS worker / scheduler)
//   * `adminDecideWithdrawal` (admin-gated callable used by the console)
//
// The module only needs Stripe and the shared ledger helper, so they are
// injected rather than re-created here (monetization.js owns the single
// Stripe client and the double-entry `createLedgerEntry`).

const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { coinsToUsd } = require('./levelConfig.cjs');
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');

const db = admin.firestore();

// Payout methods the platform can actually settle on. A Stripe Connect payout
// targets the creator's own connected account; there is no PayPal payout
// integration. Accepting a `paypal` request and then calling
// `stripe.payouts.create` without a connected account would send the creator's
// money from the PLATFORM account to an account that is not theirs.
const STRIPE_PAYOUT_METHODS = new Set(['stripe', 'stripe_connected', 'stripe_express']);

/**
 * Resolve a payout provider for a withdrawal, or explain why it cannot settle.
 *
 * The connected Stripe account is resolved server-side from `payout_settings`,
 * NEVER from the client-supplied `paymentDetails` (a client could otherwise
 * name any account, or a bogus `stripeAccount: 'connected'` string).
 *
 * @returns {Promise<{ok: true, accountId: string} | {ok: false, terminal: boolean, reason: string}>}
 */
async function resolvePayoutProvider(withdrawalData) {
  const method = withdrawalData.paymentMethod;
  if (method === 'paypal') {
    return {
      ok: false,
      terminal: true,
      reason: 'PayPal payouts are not supported. Connect a Stripe payout account to withdraw.',
    };
  }
  if (!STRIPE_PAYOUT_METHODS.has(method)) {
    return {
      ok: false,
      terminal: true,
      reason: `Unsupported payout method: ${method || 'none'}.`,
    };
  }
  const snap = await db.collection('payout_settings').doc(withdrawalData.userId).get();
  const settings = snap.exists ? snap.data() : null;
  if (settings?.status === 'disconnected') {
    return {
      ok: false,
      terminal: true,
      reason: 'The connected Stripe account was disconnected. Reconnect it before withdrawing.',
    };
  }
  if (!settings || !settings.stripeAccountId || settings.status !== 'ready') {
    return {
      ok: false,
      terminal: false,
      reason: 'No verified Stripe payout account. Complete payout onboarding before withdrawing.',
    };
  }
  return { ok: true, accountId: settings.stripeAccountId };
}

/**
 * Reject a withdrawal and release the creator's locked coins in one
 * transaction. Idempotent: a request already in a terminal state is left
 * alone, so a retried approval/rejection cannot double-release.
 */
async function rejectAndRelease(withdrawalId, withdrawalData, failureReason, { allowSentPayout = false } = {}) {
  const withdrawalRef = db.collection('withdrawal_requests').doc(withdrawalId);
  await db.runTransaction(async (t) => {
    // Firestore transactions require every read BEFORE the first write. The
    // previous order updated `lockedCoins` and then ran `t.get(query)`, which
    // throws ("transactions require all reads before all writes"), so rejecting
    // a withdrawal failed and the creator's locked coins stayed stranded.
    const freshSnap = await t.get(withdrawalRef);
    if (!freshSnap.exists) return;
    const fresh = freshSnap.data();
    const status = fresh.status;
    const allowedStatus = status === 'pending' || status === 'pending_review'
      || (allowSentPayout && status === 'processing');
    if (!allowedStatus) return;
    // A payout that already left the platform cannot be rejected by returning
    // the locked coins: that would pay the creator twice. It must be settled
    // (idempotent payout retry) or reversed by the provider failure webhook.
    if (!allowSentPayout && (fresh.stripePayoutId || fresh.providerPayoutId || fresh.payoutMayExist === true)) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'A payout has already been sent for this withdrawal; wait for its provider status instead of rejecting it.'
      );
    }
    const lockSnapshot = await t.get(
      db.collection('coin_transactions')
        .where('metadata.withdrawalId', '==', withdrawalId)
        .where('type', '==', 'withdrawal_lock')
    );
    const balance = await readCoinBalance(t, withdrawalData.userId, { fallbackToPublic: true });
    const amount = Math.max(0, Math.round(Number(withdrawalData.amount) || 0));
    writeCoinBalance(t, withdrawalData.userId, {
      lockedCoins: Math.max(0, Math.max(0, Number(balance.lockedCoins) || 0) - amount),
    });
    lockSnapshot.forEach((doc) => t.update(doc.ref, {
      status: 'cancelled',
      cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
    }));
    t.update(withdrawalRef, {
      status: 'rejected',
      ...(failureReason ? { failureReason } : {}),
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  return { status: 'rejected', amount: withdrawalData.amount };
}

/**
 * Approve or reject a pending withdrawal request.
 *
 * @param {Object} deps
 * @param {Object} deps.stripe            Stripe client (already configured).
 * @param {Function} deps.createLedgerEntry (tx, debit, credit, amount, meta) => void
 * @param {number} deps.maxRetries        Firestore transaction retry count.
 * @param {string} withdrawalId
 * @param {'approve'|'reject'} action
 * @returns {Promise<{status: string, payoutId?: string, usdAmount?: number}>}
 */
async function settleWithdrawal(deps, withdrawalId, action) {
  const { stripe, createLedgerEntry, maxRetries = 5 } = deps;

  if (!withdrawalId || !['approve', 'reject'].includes(action)) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'withdrawalId and action (approve|reject) are required.'
    );
  }

  const runTransaction = async (updateFn) => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await db.runTransaction(updateFn);
      } catch (error) {
        if (attempt === maxRetries) throw error;
        await new Promise((r) => setTimeout(r, Math.pow(2, attempt) * 100));
      }
    }
    return undefined;
  };

  const withdrawalRef = db.collection('withdrawal_requests').doc(withdrawalId);
  const withdrawalSnap = await withdrawalRef.get();
  if (!withdrawalSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'Withdrawal request not found.');
  }

  const withdrawalData = withdrawalSnap.data();
  const validStatus = withdrawalData.status === 'pending' || withdrawalData.status === 'pending_review';
  if (!validStatus) {
    throw new functions.https.HttpsError('failed-precondition', 'Withdrawal already processed.');
  }

  if (action === 'approve') {
    if (!stripe) {
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
    }

    // Resolve the payout provider BEFORE locking, so a request that can never
    // be paid (PayPal, or a Stripe method with no connected account) fails
    // without leaving the withdrawal stuck in `processing`. A terminal reason
    // (no supported provider) rejects and RELEASES the creator's locked coins;
    // a non-terminal reason (onboarding incomplete) returns the request to
    // `pending` so it can settle once onboarding finishes.
    const provider = await resolvePayoutProvider(withdrawalData);
    if (!provider.ok) {
      if (provider.terminal) {
        await rejectAndRelease(withdrawalId, withdrawalData, provider.reason);
        throw new functions.https.HttpsError('failed-precondition', provider.reason);
      }
      await withdrawalRef.update({
        status: 'pending',
        processingError: provider.reason,
      });
      throw new functions.https.HttpsError('failed-precondition', provider.reason);
    }

    const serverId = `worker-${Math.random().toString(36).substring(7)}`;
    const lockExpiresAt = Date.now() + 5 * 60 * 1000;
    const lockObtained = await runTransaction(async (t) => {
      const freshSnap = await t.get(withdrawalRef);
      const curStatus = freshSnap.data().status;
      if (curStatus !== 'pending' && curStatus !== 'pending_review') return false;
      t.update(withdrawalRef, {
        status: 'processing',
        processingStartedAt: admin.firestore.FieldValue.serverTimestamp(),
        lockOwner: serverId,
        lockExpiresAt: new Date(lockExpiresAt),
      });
      return true;
    });

    if (!lockObtained) {
      throw new functions.https.HttpsError('aborted', 'Withdrawal is being processed by another request.');
    }

    // Verify the creator still holds the locked coins BEFORE moving any real
    // money. A Stripe payout is irreversible, so a balance that shrank between
    // the request and the approval (a concurrent spend, an admin debit) must
    // fail here rather than after a payout has already been sent. The finalize
    // transaction below re-checks, but it runs after Stripe and cannot
    // un-send the money.
    //
    // A failed settlement must also RELEASE the hold: `lockedCoins` is what
    // makes the coins unavailable in the wallet, so leaving it set would strand
    // the creator's balance forever on a withdrawal that never pays out.
    const preflight = await runTransaction(async (t) => {
      const freshSnap = await t.get(withdrawalRef);
      if (freshSnap.data().status !== 'processing' || freshSnap.data().lockOwner !== serverId) {
        throw new Error('Invalid lock state.');
      }
      if ((await t.get(db.collection('users_private').doc(withdrawalData.userId))).data()?.payoutHold === true) {
        throw new functions.https.HttpsError('failed-precondition', 'Payouts on hold.');
      }
      const bal = await readCoinBalance(t, withdrawalData.userId, { fallbackToPublic: true });
      const balance = bal.coins;
      const locked = bal.lockedCoins;
      const lockSnapshot = await t.get(
        db.collection('coin_transactions')
          .where('metadata.withdrawalId', '==', withdrawalId)
          .where('type', '==', 'withdrawal_lock')
      );
      if (locked < withdrawalData.amount || balance < withdrawalData.amount) {
        if (freshSnap.data().payoutMayExist === true || freshSnap.data().stripePayoutId) {
          throw new functions.https.HttpsError(
            'failed-precondition',
            'This withdrawal has an uncertain payout state; reconcile it before releasing the locked coins.'
          );
        }
        const releaseAmount = Math.min(withdrawalData.amount, locked);
        if (releaseAmount > 0) {
          const releasePatch = { lockedCoins: admin.firestore.FieldValue.increment(-releaseAmount) };
          if (bal.data?.coins === undefined) {
            releasePatch.coins = balance;
            releasePatch.lockedCoins = Math.max(0, locked - releaseAmount);
          }
          writeCoinBalance(t, withdrawalData.userId, releasePatch);
        }
        lockSnapshot.forEach((doc) => t.update(doc.ref, {
          status: 'cancelled',
          cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
        }));
        t.update(withdrawalRef, {
          status: 'failed',
          failureReason: 'Insufficient balance before payout.',
          lockOwner: admin.firestore.FieldValue.delete(),
          lockExpiresAt: admin.firestore.FieldValue.delete(),
        });
        return false;
      }
      return true;
    });
    if (!preflight) {
      throw new functions.https.HttpsError('failed-precondition', 'Insufficient balance to settle this withdrawal.');
    }

    // Convert through the shared helper so the settled payout uses exactly the
    // same rate/rounding policy the wallet and payout screens display. There is
    // no caller-supplied rate override — a second rate is how a payout drifts
    // from what the creator was shown.
    const usdAmount = coinsToUsd(withdrawalData.amount);
    const stripeAmount = Math.round(usdAmount * 100);
    const stripeIdempotencyKey = `wd_${withdrawalId}`;
    if (!stripe || typeof stripe.transfers?.create !== 'function') {
      // No provider call was attempted, so this is a definite non-payout: clear
      // the lock without marking the payout as possibly existing.
      await withdrawalRef.update({
        status: 'pending',
        processingError: 'Payments are not configured.',
        lockOwner: admin.firestore.FieldValue.delete(),
        lockExpiresAt: admin.firestore.FieldValue.delete(),
      });
      throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured.');
    }
    // Mark the intent before the network call. A crash between Stripe creating
    // the payout and this document recording its id must not let recovery reset
    // the request to `pending` and a reject release coins for a payout that
    // already left the platform.
    await withdrawalRef.update({ payoutMayExist: true });
    let payout;
    try {
      // One payout rail: move the creator's money from the platform balance to
      // their connected account with a transfer, exactly like
      // `creatorFinance.processCreatorPayout`. The old
      // `payouts.create(stripeAccount: …)` paid out from the connected
      // account's own (usually empty) balance, so a second balance model was
      // required to make it work (N982).
      payout = await stripe.transfers.create(
        {
          amount: stripeAmount,
          currency: 'usd',
          destination: provider.accountId,
          metadata: { withdrawalId, userId: withdrawalData.userId || null },
        },
        { idempotencyKey: stripeIdempotencyKey }
      );
    } catch (stripeError) {
      // A request rejection (invalid amount/destination) is a definite
      // non-payout. A network/API error is ambiguous: the payout may exist, so
      // the retry must reuse the same idempotency key and a reject must not
      // return coins while a payout could be in flight.
      const definiteRejection = stripeError?.type === 'StripeInvalidRequestError'
        || stripeError?.type === 'StripeCardError';
      await withdrawalRef.update({
        status: 'pending',
        processingError: stripeError.message,
        ...(definiteRejection
          ? { payoutMayExist: admin.firestore.FieldValue.delete() }
          : { payoutMayExist: true }),
        lockOwner: admin.firestore.FieldValue.delete(),
        lockExpiresAt: admin.firestore.FieldValue.delete(),
      });
      throw new functions.https.HttpsError(
        definiteRejection ? 'failed-precondition' : 'unavailable',
        `Stripe payout failed: ${stripeError.message}`
      );
    }

    if (!payout || payout.status === 'failed' || payout.status === 'canceled') {
      // No money left the platform; release the creator's locked coins rather
      // than leaving the request in a state that retries the same failed
      // idempotency key forever.
      await rejectAndRelease(
        withdrawalId,
        withdrawalData,
        `Payout provider returned ${payout?.status || 'no payout'}.`,
        { allowSentPayout: true },
      );
      throw new functions.https.HttpsError('unavailable', 'The payout provider did not complete the payout.');
    }

    await withdrawalRef.update({ stripePayoutId: payout.id, providerPayoutId: payout.id });

    await runTransaction(async (t) => {
      const finalSnap = await t.get(withdrawalRef);
      if (finalSnap.data().status !== 'processing' || finalSnap.data().lockOwner !== serverId) {
        throw new Error('Invalid lock state.');
      }

      const finalBal = await readCoinBalance(t, withdrawalData.userId, { fallbackToPublic: true });
      const currentBalance = finalBal.coins;
      const currentLocked = finalBal.lockedCoins;
      // Read (not write) the lock rows here, before any write: the completion
      // path never settled them, only the rejection path did, so every paid-out
      // withdrawal left a live `withdrawal_lock` of the same amount behind —
      // any history or reconciliation that sums locks double-counted it.
      const lockSnapshot = await t.get(
        db.collection('coin_transactions')
          .where('metadata.withdrawalId', '==', withdrawalId)
          .where('type', '==', 'withdrawal_lock')
      );

      // The Stripe payout is already sent, so this transaction must never mark
      // the withdrawal failed: that would leave the creator paid AND locked.
      // A concurrent admin debit can only shorten the balance; record the
      // shortfall on the payout and still debit the full amount.
      const settlementShortfall = Math.max(0, withdrawalData.amount - currentBalance);
      const lockShortfall = Math.max(0, withdrawalData.amount - currentLocked);
      const finalizePatch = finalBal.data?.coins === undefined
        ? {
            coins: currentBalance - withdrawalData.amount,
            lockedCoins: Math.max(0, currentLocked - withdrawalData.amount),
            lastWithdrawalCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
          }
        : {
            coins: admin.firestore.FieldValue.increment(-withdrawalData.amount),
            // Clamp: a concurrent debit can leave less locked than the request;
            // an increment would drive lockedCoins negative and inflate the
            // available balance.
            lockedCoins: Math.max(0, currentLocked - withdrawalData.amount),
            lastWithdrawalCompletedAt: admin.firestore.FieldValue.serverTimestamp(),
          };
      writeCoinBalance(t, withdrawalData.userId, finalizePatch);
      if (settlementShortfall > 0 || lockShortfall > 0) {
        t.set(db.collection('admin_notifications').doc(`withdrawal_shortfall_${withdrawalId}`), {
          type: 'withdrawal_settlement_shortfall',
          withdrawalId,
          userId: withdrawalData.userId,
          amount: withdrawalData.amount,
          currentBalance,
          currentLocked,
          settlementShortfall,
          lockShortfall,
          payoutId: payout.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
      }

      const finalTxRef = db.collection('coin_transactions').doc();
      t.set(finalTxRef, {
        userId: withdrawalData.userId, type: 'debit', amount: withdrawalData.amount,
        reason: 'withdrawal_completed',
        metadata: { withdrawalId, stripePayoutId: payout.id, usdAmount },
        balanceAfter: currentBalance - withdrawalData.amount,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      createLedgerEntry(t, `users:${withdrawalData.userId}`, 'system:reserve', withdrawalData.amount, {
        reason: 'withdrawal',
        transactionId: finalTxRef.id,
        payoutId: payout.id,
      });

      lockSnapshot.forEach((doc) => t.update(doc.ref, {
        status: 'settled',
        settledAt: admin.firestore.FieldValue.serverTimestamp(),
        metadata: { ...(doc.data().metadata || {}), payoutId: payout.id },
      }));

      // Coins redeemed for fiat leave circulation, so the incremental supply
      // counter (`system/coin_supply`, bumped by every mint/burn path) must be
      // decremented too. Without this the scheduled `auditCoins` reconciliation
      // reported permanent drift after every payout (supply counted coins the
      // creator no longer holds).
      t.set(db.collection('system').doc('coin_supply'),
        { totalCoins: admin.firestore.FieldValue.increment(-withdrawalData.amount) },
        { merge: true });

      t.update(withdrawalRef, {
        status: 'completed',
        stripePayoutId: payout.id,
        ...(settlementShortfall > 0 ? { settlementShortfall } : {}),
        ...(lockShortfall > 0 ? { lockShortfall } : {}),
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        lockOwner: admin.firestore.FieldValue.delete(),
        lockExpiresAt: admin.firestore.FieldValue.delete(),
        payoutMayExist: admin.firestore.FieldValue.delete(),
      });
    });

    return { status: 'completed', payoutId: payout.id, usdAmount, amount: withdrawalData.amount };
  }

  // action === 'reject'
  return rejectAndRelease(withdrawalId, withdrawalData);
}


/**
 * A Stripe payout can fail after `settleWithdrawal` marked the request
 * completed (bank rejection, closed account, compliance hold). The coins were
 * already burned and the balance debited, so the failure must be reversed:
 * restore the creator's coins and supply, and record the request as failed so
 * it can be requested again. Idempotent on the request status.
 */
async function reverseFailedPayout(payoutId, { reason = '', createLedgerEntry } = {}) {
  if (!payoutId) return { success: false, reason: 'missing payout id' };
  const query = await db.collection('withdrawal_requests')
    .where('stripePayoutId', '==', payoutId).limit(1).get();
  if (query.empty) return { success: false, reason: 'withdrawal not found' };
  const withdrawalRef = query.docs[0].ref;
  const withdrawalId = withdrawalRef.id;

  return db.runTransaction(async (t) => {
    const freshSnap = await t.get(withdrawalRef);
    if (!freshSnap.exists) return { success: false, reason: 'withdrawal not found' };
    const withdrawal = freshSnap.data();
    if (['failed', 'rejected'].includes(withdrawal.status)) {
      return { success: true, alreadyReversed: true, withdrawalId };
    }

    const balance = await readCoinBalance(t, withdrawal.userId, { fallbackToPublic: true });
    const lockSnapshot = await t.get(
      db.collection('coin_transactions')
        .where('metadata.withdrawalId', '==', withdrawalId)
        .where('type', '==', 'withdrawal_lock')
    );
    const amount = Math.max(0, Number(withdrawal.amount) || 0);
    const wasCompleted = withdrawal.status === 'completed';

    if (wasCompleted && amount > 0) {
      writeCoinBalance(t, withdrawal.userId, {
        coins: balance.data?.coins === undefined
          ? balance.coins + amount
          : admin.firestore.FieldValue.increment(amount),
      });
      const txRef = db.collection('coin_transactions').doc();
      t.set(txRef, {
        userId: withdrawal.userId,
        type: 'credit',
        amount,
        reason: 'withdrawal_payout_failed',
        metadata: { withdrawalId, stripePayoutId: payoutId },
        idempotencyKey: `withdrawal_payout_failed_${payoutId}`,
        balanceAfter: balance.coins + amount,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });
      if (typeof createLedgerEntry === 'function') {
        createLedgerEntry(t, 'system:reserve', `users:${withdrawal.userId}`, amount, {
          reason: 'withdrawal_payout_failed',
          transactionId: txRef.id,
          payoutId,
        });
      }
      t.set(db.collection('system').doc('coin_supply'), {
        totalCoins: admin.firestore.FieldValue.increment(amount),
      }, { merge: true });
    } else if (!wasCompleted && amount > 0) {
      const locked = Math.max(0, Number(balance.lockedCoins) || 0);
      const releaseAmount = Math.min(amount, locked);
      if (releaseAmount > 0) {
        writeCoinBalance(t, withdrawal.userId, {
          lockedCoins: balance.data?.coins === undefined
            ? Math.max(0, locked - releaseAmount)
            : admin.firestore.FieldValue.increment(-releaseAmount),
        });
      }
      lockSnapshot.forEach((doc) => t.update(doc.ref, {
        status: 'cancelled',
        cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
      }));
    }

    t.update(withdrawalRef, {
      status: 'failed',
      failureReason: String(reason || 'Payout provider failed the transfer').slice(0, 500),
      payoutFailedAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(wasCompleted ? { payoutReversedAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
      lockOwner: admin.firestore.FieldValue.delete(),
      lockExpiresAt: admin.firestore.FieldValue.delete(),
    });
    t.set(db.collection('admin_notifications').doc(`withdrawal_payout_failed_${payoutId}`), {
      type: 'withdrawal_payout_failed',
      withdrawalId,
      userId: withdrawal.userId,
      amount,
      payoutId,
      reason: String(reason || '').slice(0, 500),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return { success: true, withdrawalId, restoredCoins: wasCompleted ? amount : 0 };
  });
}

module.exports = { settleWithdrawal, STRIPE_PAYOUT_METHODS, reverseFailedPayout };
