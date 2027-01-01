// src/services/walletService.js
//
// Double-entry, ledger-backed, multi-state transactions.

import { TRANSACTION_STATES } from './levelSystemService.js';
import { getFirestoreInstance } from '../firebase/firebase.js';
import { collection, query, where, orderBy, limit, getDocs, startAfter, doc, getDoc } from 'firebase/firestore';
import { logger } from '../utils/Logger.js';
import { PRIVATE_PROFILE_COLLECTION } from '../config/profileContracts.js';
import { resolveLevelValue } from './profileReadModel.js';

const finiteOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

class WalletService {
  /**
   * Returns current wallet balances and economic projections.
   */
  async getWalletOverview(userId) {
    if (!userId) return null;

    try {
      const db = await getFirestoreInstance();
      const userSnap = await getDoc(doc(db, 'users', userId));
      const userData = userSnap.exists() ? userSnap.data() : {};

      // The balance and withdrawal hold live on users_private/{uid} (owner/admin
      // readable) — never the world-readable users/{uid} (N324).
      let balanceData = {};
      try {
        const privateSnap = await getDoc(doc(db, PRIVATE_PROFILE_COLLECTION, userId));
        if (privateSnap.exists()) balanceData = privateSnap.data();
      } catch (e) {
        logger.warn('Private balance read failed; wallet balance unknown', { userId, error: e?.message });
      }

      // An absent balance field is *unknown*, not 0: the wallet card would
      // otherwise claim an empty ledger it never read. A present field of 0
      // stays a real 0.
      const coins = finiteOrNull(balanceData.coins ?? balanceData.coinBalance);
      const totalEarned = finiteOrNull(userData.totalEarned ?? userData.lifetimeCoinsEarned);
      const totalSpent = finiteOrNull(userData.totalSpent);

      // `lockedCoins` is the server's authoritative hold (functions/monetization.js
      // requestWithdrawal increments it in the same transaction that writes the
      // request). Availability MUST be derived from it, not by summing request
      // rows: the previous query only counted ['pending','processing'] and so
      // ignored `pending_review`, letting the wallet advertise more spendable
      // coins than the server would actually allow. The query is now display-only.
      const lockedRaw = balanceData.lockedCoins;
      const lockedCoins = lockedRaw == null || lockedRaw === ''
        ? 0
        : finiteOrNull(lockedRaw);
      const normalizedLocked = lockedCoins == null ? null : Math.max(0, lockedCoins);
      const availableCoins = coins == null || normalizedLocked == null
        ? null
        : Math.max(0, coins - normalizedLocked);

      // Gifts, tips and marketplace purchases spend purchased coin allocations
      // only (`functions/creatorFinance.js#spendPurchasedCoins`). The raw
      // balance also contains promotional/earned coins, so showing it as
      // spendable advertised a purchase the server would reject.
      let purchasedCoins = null;
      try {
        const allocationsRef = collection(db, 'coin_allocations');
        purchasedCoins = 0;
        let cursor = null;
        for (let page = 0; page < 10; page += 1) {
          const allocationsSnap = cursor
            ? await getDocs(query(
                allocationsRef,
                where('uid', '==', userId),
                where('remainingCoins', '>', 0),
                orderBy('createdAt', 'asc'),
                startAfter(cursor),
                limit(500)
              ))
            : await getDocs(query(
                allocationsRef,
                where('uid', '==', userId),
                where('remainingCoins', '>', 0),
                orderBy('createdAt', 'asc'),
                limit(500)
              ));
          allocationsSnap.forEach((d) => {
            purchasedCoins += Math.max(0, Number(d.data()?.remainingCoins) || 0);
          });
          if (allocationsSnap.size < 500) break;
          cursor = allocationsSnap.docs[allocationsSnap.docs.length - 1] || null;
          // A capped sum is not a total. Mark the value unknown rather than
          // showing a smaller spendable balance than the server would honour.
          if (page === 9) purchasedCoins = null;
        }
      } catch (e) {
        purchasedCoins = null;
        logger.warn('Purchased coin allocation read failed; spendable total unknown', { error: e?.message });
      }

      // Fetch pending withdrawals for the itemised breakdown only when coins are actually locked.
      let pendingWithdrawals = null;
      if (normalizedLocked != null && normalizedLocked > 0) {
        try {
          const wCol = collection(db, 'withdrawal_requests');
          const wQ = query(
            wCol,
            where('userId', '==', userId),
            where('status', 'in', ['pending', 'pending_review', 'processing']),
            limit(100)
          );
          const wSnap = await getDocs(wQ);
          pendingWithdrawals = 0;
          wSnap.forEach((d) => {
            pendingWithdrawals += Number(d.data().amount || 0);
          });
        } catch (e) {
          logger.warn('Pending withdrawals read failed; available balance may be overstated', { userId, error: e?.message });
        }
      }

      const spendablePurchasedCoins = purchasedCoins == null || availableCoins == null
        ? null
        : Math.min(purchasedCoins, availableCoins);

      return {
        userId,
        coins,
        availableCoins,
        spendablePurchasedCoins,
        purchasedCoins,
        pendingCoins: pendingWithdrawals,
        heldCoins: normalizedLocked,
        totalEarned,
        totalSpent,
        monetizationEligible: Boolean(userData.monetizationEligible || userData.isCreator),
        // Raw identity fields the withdrawal gate needs. The level gate itself
        // is evaluated with the canonical `getCreatorCapabilities`, never a
        // local `level >= N` comparison.
        // Null (not 1) when the profile has no level, so the screen's honest
        // "your level is not yet available" branch is reachable instead of a
        // fabricated "you are Level 1".
        level: resolveLevelValue(userData.level),
        isVerified: Boolean(userData.isVerified || userData.verified),
        isCreator: Boolean(userData.isCreator),
        creatorTier: userData.creatorTier || userData.creatorStatus || null,
        currency: 'COINS',
      };
    } catch (err) {
      logger.error('[WalletService] getWalletOverview failed:', { userId, error: err.message });
      throw err;
    }
  }

  /**
   * Fetch recent ledger transactions for the user.
   */
  async getTransactions(userId, maxResults = 25) {
    if (!userId) return [];
    const boundedLimit = Math.min(100, Math.max(1, Math.trunc(Number(maxResults) || 25)));

    try {
      const db = await getFirestoreInstance();
      const txCol = collection(db, 'coin_transactions');
      const q = query(
        txCol,
        where('userId', '==', userId),
        orderBy('createdAt', 'desc'),
        limit(boundedLimit)
      );

      const snap = await getDocs(q);
      return snap.docs.map((d) => {
        const item = d.data();
        return {
          id: d.id,
          ...item,
          status: item.status || TRANSACTION_STATES.COMPLETED,
          createdAt: item.createdAt?.toDate?.() || new Date(),
        };
      });
    } catch (err) {
      // A failed ledger read must not render as "No ledger transactions
      // recorded yet." — an empty list is a claim the read never confirmed.
      logger.error('[WalletService] getTransactions failed:', { userId, error: err.message });
      throw err;
    }
  }

}

export const walletService = new WalletService();
export default walletService;
