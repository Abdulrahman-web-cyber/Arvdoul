/**
 * src/__tests__/profilePostVisibilityScopes.test.js
 *
 * The profile grid used to hardcode `visibility == 'public'`, so an approved
 * follower never saw the author's followers-only posts and a mutual friend
 * never saw friends-only posts even though `postListableShape` allows both.
 *
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

jest.unstable_mockModule('../utils/CountersManager.js', () => ({
  countersManager: { applyAll: async () => {}, apply: async () => {}, get: async () => 0 },
  CountersManager: class {},
}));

jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  getSocialGraphService: () => ({
    getHiddenAuthorIds: async () => new Set(),
    getEdgeSet: async () => new Map(),
  }),
  socialGraphService: {},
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

test('the profile post count uses the same follower/friend visibility scopes', async () => {
  const svc = getFirestoreService();
  const whereCalls = installFakeFirestore(svc);
  svc.firestoreMethods.getCountFromServer = async (q) => {
    whereCalls.push(...q.constraints.filter((c) => c.field));
    return { data: () => ({ count: 1 }) };
  };
  svc.cache.clear();

  await svc.getUserPostsCount('author-1', {
    viewerId: 'viewer-1',
    isFollowing: true,
    isMutualFriend: true,
  });

  const visibility = whereCalls.find((c) => c.field === 'visibility');
  expect(visibility.op).toBe('in');
  expect(visibility.value).toEqual(['public', 'followers', 'friends']);
});

test('the list rules authorize the friends-only scope the profile query requests', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const start = rules.indexOf('function postListableShape()');
  expect(start).toBeGreaterThan(-1);
  const body = rules.slice(start, rules.indexOf('\n    }', start));

  expect(body).toMatch(/visibility == 'friends'/);
  expect(body).toMatch(/followEdgeExists\(uid\(\), resource\.data\.authorId\)[\s\S]*followEdgeExists\(resource\.data\.authorId, uid\(\)\)/);
});
