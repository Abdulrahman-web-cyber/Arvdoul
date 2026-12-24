import { beforeEach, beforeAll, describe, expect, it, jest } from '@jest/globals';

const docs = new Map();
let allocationPages = [];
let withdrawalRows = [];
let transactionRows = [];
let lastLimit = null;

const snapshot = (rows) => ({
  size: rows.length,
  docs: rows.map((row) => ({ data: () => row })),
  forEach: (fn) => rows.forEach((row) => fn({ data: () => row })),
});

const getDoc = jest.fn(async (ref) => {
  if (!docs.has(ref.path)) return { exists: () => false, data: () => ({}) };
  const data = docs.get(ref.path);
  return { exists: () => true, data: () => data };
});

const getDocs = jest.fn(async (q) => {
  if (q.__col === 'coin_allocations') return snapshot(allocationPages.shift() || []);
  if (q.__col === 'withdrawal_requests') return snapshot(withdrawalRows);
  if (q.__col === 'coin_transactions') return snapshot(transactionRows);
  return snapshot([]);
});

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
}));

jest.unstable_mockModule('firebase/firestore', () => ({
  collection: (_db, name) => ({ __col: name }),
  query: (col, ...constraints) => ({ ...col, constraints }),
  where: (field, op, value) => ({ __where: [field, op, value] }),
  orderBy: (field, direction) => ({ __orderBy: [field, direction] }),
  limit: (value) => { lastLimit = value; return { __limit: value }; },
  startAfter: (cursor) => ({ __startAfter: cursor }),
  doc: (_db, ...segments) => ({ path: segments.join('/') }),
  getDoc,
  getDocs,
}));

let walletService;

beforeAll(async () => {
  ({ walletService } = await import('../services/walletService.js'));
});

beforeEach(() => {
  docs.clear();
  allocationPages = [];
  withdrawalRows = [];
  transactionRows = [];
  lastLimit = null;
  getDoc.mockClear();
  getDocs.mockClear();
});

describe('walletService.getWalletOverview numeric honesty', () => {
  it('keeps an unreadable balance and earned total unknown instead of rendering NaN', async () => {
    docs.set('users/u1', { totalEarned: 'not-a-number', totalSpent: '4', level: '3.7' });
    docs.set('users_private/u1', { coins: 'garbage', lockedCoins: '2' });

    const overview = await walletService.getWalletOverview('u1');

    expect(overview.coins).toBeNull();
    expect(overview.availableCoins).toBeNull();
    expect(overview.totalEarned).toBeNull();
    expect(overview.totalSpent).toBe(4);
    expect(overview.heldCoins).toBe(2);
    expect(overview.level).toBe(3);
  });

  it('subtracts the authoritative hold and sums real purchased allocations', async () => {
    docs.set('users/u1', { totalEarned: 40, totalSpent: 10, level: 5 });
    docs.set('users_private/u1', { coins: 20, lockedCoins: 5 });
    allocationPages = [[{ remainingCoins: 3 }, { remainingCoins: 4 }]];
    withdrawalRows = [{ amount: 5 }];

    const overview = await walletService.getWalletOverview('u1');

    expect(overview.coins).toBe(20);
    expect(overview.heldCoins).toBe(5);
    expect(overview.availableCoins).toBe(15);
    expect(overview.purchasedCoins).toBe(7);
    expect(overview.pendingCoins).toBe(5);
    expect(overview.totalEarned).toBe(40);
    expect(overview.totalSpent).toBe(10);
  });

  it('treats an absent hold as zero without inventing a balance', async () => {
    docs.set('users/u1', {});
    docs.set('users_private/u1', { coins: 12 });

    const overview = await walletService.getWalletOverview('u1');

    expect(overview.coins).toBe(12);
    expect(overview.heldCoins).toBe(0);
    expect(overview.availableCoins).toBe(12);
  });

  it('bounds the ledger page instead of letting a caller request an unbounded read', async () => {
    transactionRows = [{ id: 'tx1', status: 'completed' }];

    await walletService.getTransactions('u1', 100000);

    expect(lastLimit).toBe(100);
  });
});
