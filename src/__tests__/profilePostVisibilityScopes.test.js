/**
 * src/__tests__/profilePostVisibilityScopes.test.js
 *
 * The profile grid used to hardcode `visibility == 'public'`, so an approved
 * follower never saw the author's followers-only posts and a mutual friend
 * never saw friends-only posts even though `postListableShape` allows both.
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

jest.unstable_mockModule('../utils/CountersManager.js', () => ({
  countersManager: { applyAll: async () => {}, apply: async () => {}, get: async () => 0 },
  CountersManager: class {},
}));

const { getFirestoreService } = await import('../services/firestoreService.js');

function installFakeFirestore(svc) {
  const whereCalls = [];
  svc.firestore = {};
  svc.firestoreMethods = {
    collection: (_db, name) => ({ name }),
    query: (ref, ...constraints) => ({ ref, constraints }),
    where: (field, op, value) => {
      const call = { field, op, value };
      whereCalls.push(call);
      return call;
    },
    orderBy: (field, direction = 'asc') => ({ type: 'orderBy', field, direction }),
    limit: (value) => ({ type: 'limit', value }),
    startAfter: () => ({ type: 'startAfter' }),
    doc: (_db, _name, id) => ({ id }),
    getDoc: async () => ({ exists: () => false }),
    getDocs: async () => ({ docs: [], empty: true, size: 0 }),
  };
  return whereCalls;
}

beforeEach(() => {
  const svc = getFirestoreService();
  svc.cache?.clear?.();
  svc.ensureInitialized = async () => {};
});

test('a follower/mutual-friend profile query asks for public, followers and friends scopes', async () => {
  const svc = getFirestoreService();
  const whereCalls = installFakeFirestore(svc);

  await svc.getPostsByUser('author-1', {
    viewerId: 'viewer-1',
    isFollowing: true,
    isMutualFriend: true,
    limit: 12,
    cacheFirst: false,
  });

  const visibility = whereCalls.find((c) => c.field === 'visibility');
  expect(visibility.op).toBe('in');
  expect(visibility.value).toEqual(['public', 'followers', 'friends']);
});

test('viewing your own profile as public does not use the owner unfiltered shape', async () => {
  const svc = getFirestoreService();
  const whereCalls = installFakeFirestore(svc);

  await svc.getPostsByUser('author-1', {
    viewerId: 'author-1',
    viewAs: 'public',
    limit: 12,
    cacheFirst: false,
  });

  const visibility = whereCalls.find((c) => c.field === 'visibility');
  expect(visibility.op).toBe('==');
  expect(visibility.value).toBe('public');
  expect(whereCalls.some((c) => c.field === 'authorIsPrivate')).toBe(true);
});
