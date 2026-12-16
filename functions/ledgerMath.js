// functions/ledgerMath.js — pure helpers for ledger reconciliation (no I/O).

/**
 * Compare the newest ledger row per user with the wallet balance.
 *
 * @param {object[]} transactions coin_transactions docs (userId, balanceAfter)
 * @param {Map<string, object>} wallets uid -> users doc data
 * @returns {{ checked: number, drifts: object[] }}
 */
function compareLedgerToWallets(transactions, wallets) {
  const newest = new Map();
  for (const tx of transactions) {
    const userId = tx.userId;
    if (!userId || newest.has(userId)) continue; // page is newest-first
    newest.set(userId, tx);
  }
  const drifts = [];
  let checked = 0;
  for (const [userId, tx] of newest.entries()) {
    const wallet = wallets.get(userId);
    // A wallet that cannot be read is not evidence of drift.
    if (!wallet) continue;
    const ledgerBalance = Number(tx.balanceAfter);
    const walletBalance = Number(wallet.coins);
    if (!Number.isFinite(ledgerBalance) || !Number.isFinite(walletBalance)) continue;
    checked += 1;
    if (ledgerBalance !== walletBalance) {
      drifts.push({
        userId,
        transactionId: tx.id || null,
        ledgerBalance,
        walletBalance,
        difference: walletBalance - ledgerBalance,
      });
    }
  }
  return { checked, drifts };
}

module.exports = { compareLedgerToWallets };
