// src/__tests__/profileSocialGraph.test.js
//
// Covers the relationship reader that the profile list screens rely on.
// getFollowStates is the single source of truth for viewer->target follow state.

import { jest } from '@jest/globals';

const followsDocs = [];

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  db: {},
  auth: { currentUser: null },
  storage: {},
}));

jest.unstable_mockModule('firebase/firestore', () => ({
  collection: (_db, name) => ({ __type: 'collection', name }),
  query: (ref, ...constraints) => ({ ...ref, constraints }),
  where: (field, op, value) => ({ __type: 'where', field, op, value }),
  getDocs: async (q) => {
    const filters = (q.constraints || []).filter((c) => c.__type === 'where');
    const idOf = (d) => `${d.followerId}_${d.followingId}`;
    const matched = followsDocs.filter((d) =>
      filters.every((f) => {
        if (f.op === 'in') {
          const values = Array.isArray(f.value) ? f.value : [f.value];
          return f.field === '__name__' ? values.includes(idOf(d)) : values.includes(d[f.field]);
        }
        return d[f.field] === f.value;
      })
    );
    const docs = matched.map((d) => ({ id: idOf(d), data: () => d }));
    return {
      docs,
      forEach: (cb) => docs.forEach(cb),
      empty: docs.length === 0,
      size: docs.length,
    };
  },
  doc: () => ({}),
  getDoc: async () => ({ exists: () => false }),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  addDoc: async () => ({ id: 'x' }),
  serverTimestamp: () => '__ts__',
  runTransaction: async (_db, fn) => fn({ get: async () => ({ exists: () => false, data: () => ({}) }), set() {}, update() {}, delete() {} }),
  increment: (n) => n,
  arrayUnion: (...a) => a,
  arrayRemove: (...a) => a,
  writeBatch: () => ({ set() {}, update() {}, delete() {}, commit: async () => {} }),
  limit: (n) => ({ __type: 'limit', n }),
  documentId: () => '__name__',
  orderBy: (f, d) => ({ __type: 'orderBy', f, d }),
  startAfter: (c) => ({ __type: 'startAfter', c }),
  startAt: (c) => ({ __type: 'startAfter', c }),
  onSnapshot: () => () => {},
}));

let getUserService;

beforeAll(async () => {
  ({ getUserService } = await import('../services/userService.js'));
});

describe('getFollowStates (relationship single source of truth)', () => {
  let service;

  beforeEach(() => {
    followsDocs.length = 0;
    service = getUserService();
    service.initialized = true;
    service.firestore = {};
  });

  test('marks a target the viewer follows as isFollowing', async () => {
    followsDocs.push({ followerId: 'me', followingId: 'a' });

    const states = await service.getFollowStates('me', ['a']);

    expect(states.get('a')).toEqual({
      isFollowing: true,
      isFollower: false,
      isMutualFriend: false,
      requestStatus: null,
    });
  });

  test('marks a target that follows the viewer as isFollower', async () => {
    followsDocs.push({ followerId: 'b', followingId: 'me' });

    const states = await service.getFollowStates('me', ['b']);

    expect(states.get('b')).toEqual({
      isFollowing: false,
      isFollower: true,
      isMutualFriend: false,
      requestStatus: null,
    });
  });

  test('mutual follow is reported as isMutualFriend', async () => {
    followsDocs.push({ followerId: 'me', followingId: 'c' });
    followsDocs.push({ followerId: 'c', followingId: 'me' });

    const states = await service.getFollowStates('me', ['c']);

    expect(states.get('c')).toEqual({
      isFollowing: true,
      isFollower: true,
      isMutualFriend: true,
      requestStatus: null,
    });
  });

  test('viewer is never reported as following themselves', async () => {
    const states = await service.getFollowStates('me', ['me']);

    expect(states.get('me')).toEqual({
      isFollowing: false,
      isFollower: false,
      isMutualFriend: false,
      requestStatus: null,
    });
  });

  test('unknown targets default to no relationship', async () => {
    const states = await service.getFollowStates('me', ['x', 'y']);

    expect(states.get('x').isFollowing).toBe(false);
    expect(states.get('y').isFollowing).toBe(false);
  });

  test('returns an empty map without a viewer id', async () => {
    followsDocs.push({ followerId: 'me', followingId: 'a' });

    const states = await service.getFollowStates(null, ['a']);

    expect(states.has('a')).toBe(false);
  });

  test('deduplicates repeated target ids', async () => {
    followsDocs.push({ followerId: 'me', followingId: 'a' });

    const states = await service.getFollowStates('me', ['a', 'a', 'a']);

    expect([...states.keys()]).toEqual(['a']);
    expect(states.get('a').isFollowing).toBe(true);
  });
});