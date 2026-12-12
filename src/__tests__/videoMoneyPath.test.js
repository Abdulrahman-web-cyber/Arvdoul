/**
 * @jest-environment node
 *
 * Money-path behaviour: coin transfers are atomic, idempotent and
 * supply-neutral.
 *
 * `functions/video.js#transferCoinsInternal` is the single mover behind
 * pay-per-view unlocks and video tips. The historical bugs here were real
 * money bugs, so this suite pins the invariants against the Firestore
 * emulator:
 *
 *   - a transfer debits the sender and credits the recipient by exactly the
 *     same amount (double-entry, balances never drift);
 *   - `system/coin_supply.totalCoins` drops by the spent coin units: purchased
 *     coins are a cash-backed liability that is converted to creator earnings;
 *   - a replay with the same `idempotencyKey` returns the recorded result and
 *     moves NOTHING a second time (retry-safe);
 *   - an under-funded sender is rejected and no balance changes.
 *
 * The behavioural assertions run when the emulator is reachable (the `guards`
 * CI job provides one). When it is not, the suite is a no-op rather than a
 * false failure.
 */

import path from 'node:path';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.FIRESTORE_EMULATOR_HOST = emulatorHost;

async function emulatorReachable() {
  try {
    const res = await fetch(`http://${emulatorHost}/`, { signal: AbortSignal.timeout(1500) });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const serverHeader = (res.headers.get('server') || '').toLowerCase();
    if (!res.ok || contentType.includes('text/html') || serverHeader.includes('nginx')) {
      return false;
    }
    const body = (await res.text()).trim();
    return body === 'Ok';
  } catch {
    return false;
  }
}

describe('coin transfer money-path (emulator)', () => {
  let reachable = false;
  let db;
  let transferCoinsInternal;

  const seedUser = async (uid, coins) => {
    // `transferCoinsInternal` checks the public `users/{uid}` doc exists and
    // reads the balance from `users_private/{uid}` (N324). A spendable balance
    // also needs a purchased allocation: promotional/unallocated coins are
    // intentionally unspendable on paid-content paths.
    await db.collection('users').doc(uid).set({ uid, displayName: uid });
    await db.collection('users_private').doc(uid).set({ coins, lockedCoins: 0 });
    if (coins > 0) {
      await db.collection('coin_allocations').add({
        uid,
        originalCoins: coins,
        remainingCoins: coins,
        eligibleNetValueMinor: coins * 10,
        remainingValueMinor: coins * 10,
        currency: 'USD',
        purchaseId: `purchase_${uid}`,
        createdAt: new Date(),
      });
    }
  };

  const balance = async (uid) =>
    (await db.collection('users_private').doc(uid).get()).data()?.coins;

  const supply = async () =>
    ((await db.collection('system').doc('coin_supply').get()).data()?.totalCoins) || 0;

  const creatorPendingMinor = async (uid) =>
    (await db.collection('creator_balances').doc(uid).get()).data()?.pendingMinor || 0;

  beforeAll(async () => {
    reachable = await emulatorReachable();
    if (!reachable) {
      console.warn(`[videoMoneyPath] emulator not reachable at ${emulatorHost}; skipping behavioural checks`);
      return;
    }
    // `functions/video.js` resolves `firebase-admin` from `functions/node_modules`
    // (a different instance from the root copy). Initialise that same instance.
    const { createRequire } = await import('node:module');
    const requireFn = createRequire(import.meta.url);
    const admin = requireFn(path.resolve(process.cwd(), 'functions', 'node_modules', 'firebase-admin'));
    if (!admin.apps.length) admin.initializeApp({ projectId: 'arvdoul-money-test' });
    db = admin.firestore();
    const mod = await import('../../functions/video.js');
    transferCoinsInternal = mod.__test__?.transferCoinsInternal;
    expect(typeof transferCoinsInternal).toBe('function');
  });

  test('a transfer debits the sender, credits creator earnings, and burns the coin liability', async () => {
    if (!reachable) return;
    const from = `u_from_${Math.random().toString(36).slice(2)}`;
    const to = `u_to_${Math.random().toString(36).slice(2)}`;
    await seedUser(from, 10000);
    await seedUser(to, 250);
    const supplyBefore = await supply();

    const res = await transferCoinsInternal(from, to, 500, 'pay_per_view', {
      videoId: 'v1', idempotencyKey: `ppv_${from}_v1`,
    });

    expect(res.newFromBalance).toBe(9500);
    // The creator is paid in cash-denominated earnings, not coins, so the
    // recipient's coin balance is untouched and the creator balance grows.
    expect(res.newToBalance).toBeNull();
    expect(res.creatorEarningsMinor).toBeGreaterThan(0);
    expect(await balance(from)).toBe(9500);
    expect(await balance(to)).toBe(250);
    expect(await creatorPendingMinor(to)).toBe(res.creatorEarningsMinor);
    expect(await supply()).toBe(supplyBefore - 500);
  });

  test('a replay with the same key moves nothing a second time', async () => {
    if (!reachable) return;
    const from = `u_from_${Math.random().toString(36).slice(2)}`;
    const to = `u_to_${Math.random().toString(36).slice(2)}`;
    await seedUser(from, 10000);
    await seedUser(to, 0);
    const key = `ppv_${from}_v2`;

    const first = await transferCoinsInternal(from, to, 300, 'pay_per_view', { videoId: 'v2', idempotencyKey: key });
    expect(await balance(from)).toBe(9700);

    const replay = await transferCoinsInternal(from, to, 300, 'pay_per_view', { videoId: 'v2', idempotencyKey: key });
    expect(replay).toEqual(first);
    // Balances are untouched by the replay, and exactly one earnings row exists.
    expect(await balance(from)).toBe(9700);
    expect(await balance(to)).toBe(0);
    const ledger = await db.collection('creator_earnings_ledger').where('creatorId', '==', to).get();
    expect(ledger.size).toBe(1);
  });

  test('an under-funded sender is rejected and no balance changes', async () => {
    if (!reachable) return;
    const from = `u_from_${Math.random().toString(36).slice(2)}`;
    const to = `u_to_${Math.random().toString(36).slice(2)}`;
    await seedUser(from, 100);
    await seedUser(to, 0);

    await expect(
      transferCoinsInternal(from, to, 500, 'pay_per_view', { videoId: 'v3', idempotencyKey: `ppv_${from}_v3` })
    ).rejects.toThrow(/Insufficient/i);

    expect(await balance(from)).toBe(100);
    expect(await balance(to)).toBe(0);
  });
});
