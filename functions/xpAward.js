// functions/xpAward.js — the single server-side XP award routine.
//
// `awardExperience` (the client-facing callable) and every server action that
// grants XP (watching a rewarded ad, casting a civic vote, recording a streak
// milestone, watching a live minute) all funnel through `awardXp`. Before this
// helper existed, only the callable could award XP, so the other XP rules in
// levelConfig.cjs (ad_reward_claimed, civic_vote_cast, streak_milestone,
// live_minute) were dead configuration: nothing ever credited them.
//
// XP, level and coin rewards are server-authoritative. This module is the only
// place that mutates `experience`/`level`, so a client cannot forge an award.

const admin = require('firebase-admin');
const {
  XP_RULES,
  getLevelInfo: computeLevelInfo,
  getLevelUpReward,
} = require('./levelConfig.cjs');

const db = admin.firestore();
const { readCoinBalance, writeCoinBalance } = require('./coinBalance');
const { writeNotification } = require('./notificationWriter');
const { computeCivicStanding } = require('./civicStanding');

/**
 * Award XP for `action` to `uid` inside one transaction, applying the
 * per-action daily cap and action+source idempotency, recomputing the level and
 * crediting any level-up coin reward to the ledger + supply counter.
 *
 * @returns {Promise<object>} the same shape the awardExperience callable returns.
 */
async function awardXp(uid, action, { count = 1, source = null } = {}) {
  const rule = XP_RULES[action];
  if (!rule) throw new Error(`Unknown XP action: ${action}`);
  const idempotencyKey = source ? `${action}:${source}` : null;
  const userRef = db.doc(`users/${uid}`);
  const privateRef = db.doc(`users_private/${uid}`);

  const safeLedgerId = idempotencyKey
    ? `xp_${uid}_${idempotencyKey}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 200)
    : null;
  const xpLedgerRef = safeLedgerId ? db.collection('idempotency_ledger').doc(safeLedgerId) : null;

  let result = null;
  await db.runTransaction(async (tx) => {
    const reads = [tx.get(userRef), tx.get(privateRef)];
    if (xpLedgerRef) reads.push(tx.get(xpLedgerRef));
    const [userSnap, privateSnap, xpLedgerSnap] = await Promise.all(reads);
    const dataDoc = userSnap.exists ? userSnap.data() : {};
    const privateDoc = privateSnap.exists ? privateSnap.data() : {};

    const today = new Date().toISOString().slice(0, 10);
    const counters = privateDoc.xpCounters || dataDoc.xpCounters || {};
    const todayEntry = counters[today] || {};
    const usedTodayXp = Number(todayEntry[action]) || 0;
    const allowed = Math.max(0, Math.min(count, Math.floor((rule.dailyCap - usedTodayXp) / rule.xp)));
    const currentXp = Number(dataDoc.experience ?? dataDoc.xp) || 0;
    if (allowed <= 0) {
      result = {
        success: true,
        xpAwarded: 0,
        leveledUp: false,
        newLevel: dataDoc.level == null ? null : Number(dataDoc.level),
        experience: currentXp,
        coinReward: 0,
        capped: true,
      };
      return;
    }

    const recent = privateDoc.xpAwards || dataDoc.xpAwards || {};
    if ((xpLedgerSnap && xpLedgerSnap.exists) || (idempotencyKey && recent[idempotencyKey] === today)) {
      result = {
        success: true,
        xpAwarded: 0,
        leveledUp: false,
        newLevel: dataDoc.level == null ? null : Number(dataDoc.level),
        experience: currentXp,
        coinReward: 0,
        duplicate: true,
      };
      return;
    }

    const xpAwarded = allowed * rule.xp;
    const experience = currentXp + xpAwarded;
    const before = computeLevelInfo(currentXp);
    const after = computeLevelInfo(experience);
    const leveledUp = after.level > before.level;
    const coinReward = leveledUp ? getLevelUpReward(before.level, after.level) : 0;

    // Read coin balance BEFORE performing writes inside the transaction.
    const privBal = coinReward > 0
      ? await readCoinBalance(tx, uid, { fallbackToPublic: true })
      : null;

    // Never downgrade, never fabricate: an absent stored level counts as 0 and
    // the XP-implied level is the real value.
    const storedLevel = Number(dataDoc.level);
    const patch = {
      experience,
      level: Math.max(Number.isFinite(storedLevel) ? storedLevel : 0, after.level),
      experienceToNextLevel: after.nextLevelXp === null ? null : Math.max(0, after.nextLevelXp - experience),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    if (leveledUp) patch.lastLevelUpAt = admin.firestore.FieldValue.serverTimestamp();
    if (dataDoc.xpAwards !== undefined) patch.xpAwards = admin.firestore.FieldValue.delete();
    if (dataDoc.xpCounters !== undefined) patch.xpCounters = admin.firestore.FieldValue.delete();

    // Civic standing is derived from real aggregates and written only here /
    // by achievement evaluation. A client cannot mint reputation, influence or
    // contribution (all three are in the rules' server-authoritative list).
    const standing = computeCivicStanding(
      { ...dataDoc, experience, level: patch.level },
      dataDoc.metrics || {}
    );
    Object.assign(patch, standing);

    tx.set(userRef, patch, { merge: true });

    // Prune expired daily keys so xpAwards / xpCounters stay strictly O(today).
    const prunedAwards = {};
    for (const [k, day] of Object.entries(recent)) {
      if (day === today) {
        prunedAwards[k] = day;
      } else {
        prunedAwards[k] = admin.firestore.FieldValue.delete();
      }
    }
    if (idempotencyKey) prunedAwards[idempotencyKey] = today;

    const prunedCounters = {
      [today]: { ...todayEntry, [action]: usedTodayXp + xpAwarded },
    };
    for (const staleDay of Object.keys(counters)) {
      if (staleDay !== today) {
        prunedCounters[staleDay] = admin.firestore.FieldValue.delete();
      }
    }

    tx.set(privateRef, {
      xpAwards: prunedAwards,
      xpCounters: prunedCounters,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    const resObj = {
      success: true,
      xpAwarded,
      leveledUp,
      newLevel: patch.level,
      experience,
      coinReward,
      info: { level: patch.level, progress: after.progress, xpToNext: after.xpToNext },
      standing,
    };

    if (xpLedgerRef) {
      tx.set(xpLedgerRef, {
        function: 'awardXp',
        userId: uid,
        action,
        source: source || null,
        result: resObj,
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });
    }

    if (coinReward > 0) {
      // The reward is a real coin credit, so it lands in the same
      // coin_transactions + ledger_entries ledger the wallet reads and
      // increments the system supply, keeping ledger and supply consistent.
      // Writing the absolute post-balance also preserves a legacy fallback
      // balance on pre-migration accounts instead of initializing at 0 + reward.
      const nextCoins = privBal.coins + coinReward;
      const rewardTxRef = db.collection('coin_transactions').doc();
      tx.set(rewardTxRef, {
        userId: uid,
        type: 'credit',
        amount: coinReward,
        reason: 'level_up_reward',
        metadata: { level: after.level },
        balanceAfter: nextCoins,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
      });

      const entryId = `lvl_${uid}_${after.level}_${rewardTxRef.id}`;
      const ledgerMeta = { reason: 'level_up_reward', level: after.level, transactionId: rewardTxRef.id };
      const ledgerEntriesRef = db.collection('ledger_entries');
      tx.set(ledgerEntriesRef.doc(`${entryId}_debit`), {
        account: 'system:coin_supply',
        type: 'debit',
        amount: coinReward,
        metadata: ledgerMeta,
        transactionId: rewardTxRef.id,
        linkedEntryId: entryId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      tx.set(ledgerEntriesRef.doc(`${entryId}_credit`), {
        account: `users:${uid}`,
        type: 'credit',
        amount: coinReward,
        metadata: ledgerMeta,
        transactionId: rewardTxRef.id,
        linkedEntryId: entryId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      tx.set(db.collection('system').doc('coin_supply'),
        { totalCoins: admin.firestore.FieldValue.increment(coinReward) }, { merge: true });
      const balPatch = { coins: nextCoins };
      if (privBal.data?.lockedCoins === undefined && privBal.lockedCoins > 0) {
        balPatch.lockedCoins = privBal.lockedCoins;
      }
      writeCoinBalance(tx, uid, balPatch);
    }

    result = resObj;
  });

  if (result?.leveledUp) {
    try {
      await writeNotification(uid, {
        type: 'level_up',
        title: `Level ${result.newLevel} Unlocked!`,
        message: result.coinReward > 0
          ? `You reached Level ${result.newLevel} and earned ${result.coinReward} bonus coins.`
          : `Congratulations on reaching Level ${result.newLevel}!`,
        metadata: {
          level: result.newLevel,
          coinReward: result.coinReward || 0,
          actionUrl: '/progress',
        },
      });
    } catch (err) {
      try {
        require('firebase-functions').logger.warn('level_up notification failed', { uid, error: err.message });
      } catch {
        /* logger unavailable */
      }
    }

    try {
      const { evaluateAchievementsForUser } = require('./levelSystem');
      if (typeof evaluateAchievementsForUser === 'function') {
        await evaluateAchievementsForUser(uid);
      }
    } catch (achErr) {
      try {
        require('firebase-functions').logger.warn('level_up achievement evaluation failed', { uid, error: achErr.message });
      } catch {
        /* logger unavailable */
      }
    }
  }

  return result;
}

/** Best-effort XP grant: never throws, so a secondary action cannot fail on XP. */
async function awardXpSafe(uid, action, options) {
  try {
    return await awardXp(uid, action, options);
  } catch (err) {
    try {
      require('firebase-functions').logger.warn('awardXpSafe failed', { uid, action, error: err.message });
    } catch {
      /* the logger itself failed; nothing further can be recorded */
    }
    return { success: false, xpAwarded: 0 };
  }
}

module.exports = { awardXp, awardXpSafe };
