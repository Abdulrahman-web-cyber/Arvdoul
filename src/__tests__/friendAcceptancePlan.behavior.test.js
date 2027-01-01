/**
 * src/__tests__/friendAcceptancePlan.behavior.test.js
 *
 * Behavioural coverage for friend acceptance (replaces reliance on source-text
 * assertions for the counter combinatorics).
 *
 * Pins:
 *   - the pure plan: only a genuinely missing edge yields +1; a legacy duplicate
 *     is folded without double-counting; removing a duplicate decrements once.
 *   - acceptFriendRequest is idempotent (a processed request is rejected and
 *     increments nothing).
 *   - counters are incremented only for the edges that are actually materialised.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const QueryConstraintBrand = Symbol('QueryConstraint');
const isConstraint = (c) => c && c[QueryConstraintBrand] === true;

const firestoreMock = {
  collection: () => ({}),
  collectionGroup: () => ({}),
  doc: (_db, coll, id) => ({ __doc: true, coll, id }),
  getDoc: async (ref) => ({
    id: ref.id,
    exists: () => ref.id in (globalThis.__docs || {}),
    data: () => (globalThis.__docs || {})[ref.id],
  }),
  getDocs: async () => {
    const docs = [];
    return { docs, size: 0, empty: true, forEach: (cb) => docs.forEach(cb) };
  },
  query: (base, ...constraints) => {
    for (const c of constraints) {
      if (!isConstraint(c)) throw new Error(`Invalid QueryConstraint: ${String(c)}`);
    }
    return {};
  },
  where: () => ({ [QueryConstraintBrand]: true }),
  orderBy: () => ({ [QueryConstraintBrand]: true }),
  limit: () => ({ [QueryConstraintBrand]: true }),
  startAfter: () => ({ [QueryConstraintBrand]: true }),
  startAt: () => ({ [QueryConstraintBrand]: true }),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  addDoc: async () => ({ id: 'new' }),
  serverTimestamp: () => null,
  increment: (n) => n,
  arrayUnion: () => ({}),
  arrayRemove: () => ({}),
  writeBatch: () => ({ set: () => {}, update: () => {}, commit: async () => {} }),
  runTransaction: async (_db, fn) => fn({
    get: async (ref) => {
      if (ref.coll === 'friend_requests') {
        return {
          exists: () => Boolean(globalThis.__req),
          id: ref.id,
          data: () => globalThis.__req || {},
        };
      }
      if (ref.coll === 'follows') {
        return {
          exists: () => (globalThis.__followEdges || new Set()).has(ref.id),
          id: ref.id,
          data: () => ({}),
        };
      }
      return { exists: () => false, id: ref.id, data: () => ({}) };
    },
    update: () => {},
    set: () => {},
    delete: () => {},
  }),
  onSnapshot: () => () => {},
  getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
  Timestamp: { now: () => ({ toDate: () => new Date() }) },
};

jest.unstable_mockModule('firebase/firestore', () => firestoreMock);
jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: { uid: 'owner' } }),
  db: {},
  auth: { currentUser: { uid: 'owner' } },
  storage: {},
}));
jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

const incrementInTransaction = jest.fn(async () => {});
const invalidate = jest.fn();
jest.unstable_mockModule('../utils/CountersManager.js', () => ({
  countersManager: {
    incrementInTransaction,
    invalidate,
    _ensure: async () => {},
    get: async () => 0,
    apply: () => {},
    applyAll: () => {},
  },
}));

const applyFollowMutation = jest.fn();
const graphInvalidate = jest.fn();
jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  socialGraphService: { applyFollowMutation, invalidate: graphInvalidate },
  getSocialGraphService: () => ({ applyFollowMutation, invalidate: graphInvalidate }),
}));

const awardExperience = jest.fn(async () => ({}));
jest.unstable_mockModule('../services/levelSystemService.js', () => ({
  levelSystemService: { awardExperience, recordActiveDay: async () => ({}) },
}));

const { getUserService } = await import('../services/userService.js');

function primed(svc) {
  svc.firestore = {};
  svc._ensureInitialized = async () => {};
  svc._invalidateUserCache = () => {};
  svc._notifyFriendRequestsChanged = () => {};
  svc._getNotificationsService = async () => ({ sendNotification: async () => {} });
  svc._isBlockedPair = async () => false;
  svc.getUserProfile = async () => ({ displayName: 'Accepter' });
  return svc;
}

beforeEach(() => {
  globalThis.__docs = {};
  globalThis.__req = { fromUserId: 'requester', toUserId: 'owner', status: 'pending' };
  globalThis.__followEdges = new Set();
  incrementInTransaction.mockClear();
  invalidate.mockClear();
  applyFollowMutation.mockClear();
});

describe('_resolveFriendAcceptancePlan (pure combinatorics)', () => {
  const svc = getUserService();
  const plan = (f, r, lf, lr) => svc._resolveFriendAcceptancePlan({
    forwardExists: f, reverseExists: r, legacyForwardExists: lf, legacyReverseExists: lr,
  });

  test('both edges missing, no legacy: create both, +1/+1', () => {
    expect(plan(false, false, false, false)).toMatchObject({
      createForward: true, createReverse: true, forwardDelta: 1, reverseDelta: 1,
    });
  });

  test('both edges missing but legacy duplicates exist: fold, no double count', () => {
    expect(plan(false, false, true, true)).toMatchObject({
      createForward: true, createReverse: true, forwardDelta: 0, reverseDelta: 0,
      deleteLegacyForward: true, deleteLegacyReverse: true,
    });
  });

  test('canonical edges already exist, no legacy: nothing to do', () => {
    expect(plan(true, true, false, false)).toMatchObject({
      createForward: false, createReverse: false, forwardDelta: 0, reverseDelta: 0,
    });
  });

  test('canonical exists but legacy duplicate exists: remove duplicate, -1 exactly once', () => {
    expect(plan(true, true, true, true)).toMatchObject({
      createForward: false, createReverse: false, forwardDelta: -1, reverseDelta: -1,
      deleteLegacyForward: true, deleteLegacyReverse: true,
    });
  });

  test('mixed direction is independent', () => {
    expect(plan(true, false, true, false)).toMatchObject({
      createForward: false, createReverse: true, forwardDelta: -1, reverseDelta: 1,
    });
  });
});

describe('acceptFriendRequest (behavioural, through the transaction)', () => {
  test('new mutual friendship increments all four counters and reports +1/+1', async () => {
    const svc = primed(getUserService());
    const res = await svc.acceptFriendRequest('requester_owner', 'owner');

    expect(res).toMatchObject({
      success: true, createdForward: true, createdReverse: true, deltaForward: 1, deltaReverse: 1,
    });
    expect(incrementInTransaction).toHaveBeenCalledTimes(4);
    const calls = incrementInTransaction.mock.calls.map((c) => {
      const a = c[1];
      return `${a.docPath}|${a.field}|${a.amount || 1}`;
    });
    expect(calls).toEqual([
      'users/owner|followerCount|1',
      'users/requester|followingCount|1',
      'users/requester|followerCount|1',
      'users/owner|followingCount|1',
    ]);
    const applied = applyFollowMutation.mock.calls.map((c) => c[2].deltaApplied);
    expect(applied).toEqual([1, 1]);
  });

  test('an already-accepted request is rejected and increments nothing (idempotent)', async () => {
    globalThis.__req = { fromUserId: 'requester', toUserId: 'owner', status: 'accepted' };
    const svc = primed(getUserService());
    await expect(svc.acceptFriendRequest('requester_owner', 'owner')).rejects.toThrow('Already processed');
    expect(incrementInTransaction).not.toHaveBeenCalled();
  });

  test('only the missing reverse edge is counted when the forward edge already exists', async () => {
    globalThis.__followEdges = new Set(['requester_owner']);
    const svc = primed(getUserService());
    const res = await svc.acceptFriendRequest('requester_owner', 'owner');

    expect(res).toMatchObject({ success: true, createdForward: false, createdReverse: true, deltaForward: 0, deltaReverse: 1 });
    expect(incrementInTransaction).toHaveBeenCalledTimes(2);
    const calls = incrementInTransaction.mock.calls.map((c) => `${c[1].docPath}|${c[1].field}`);
    expect(calls).toEqual(['users/requester|followerCount', 'users/owner|followingCount']);
    const applied = applyFollowMutation.mock.calls.map((c) => c[2].deltaApplied);
    expect(applied).toEqual([0, 1]);
  });

  test('a blocked pair closes the request without minting edges or counters', async () => {
    const svc = primed(getUserService());
    svc._isBlockedPair = async () => true;
    const res = await svc.acceptFriendRequest('requester_owner', 'owner');
    expect(res).toEqual({ success: false, blocked: true });
    expect(incrementInTransaction).not.toHaveBeenCalled();
  });
});
