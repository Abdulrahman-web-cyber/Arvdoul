// src/__tests__/userServiceBlockReaders.test.js
//
// A block is a mutual denial: a surface that hides blocked content must hide
// BOTH the users the viewer blocked and the users who blocked the viewer.
// `userService.getBlockedUserIds` delegates the union to the social-graph
// spine's `getBlockedPairIds` (paged to exhaustion), rather than re-reading
// only the outgoing `blocked` list.

import { jest } from '@jest/globals';

const getBlockedPairIds = jest.fn();

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  db: {},
  auth: { currentUser: null },
  storage: {},
}));

jest.unstable_mockModule('../services/socialGraphService.js', () => ({
  getSocialGraphService: () => ({ getBlockedPairIds }),
  socialGraphService: { getBlockedPairIds },
}));

let getUserService;

beforeAll(async () => {
  ({ getUserService } = await import('../services/userService.js'));
});

beforeEach(() => getBlockedPairIds.mockReset());

describe('userService.getBlockedUserIds (both block directions)', () => {
  test('returns the union resolved by the graph spine', async () => {
    getBlockedPairIds.mockResolvedValue(new Set(['blocked-by-me', 'blocks-me']));

    const res = await getUserService().getBlockedUserIds('viewer-1');

    expect(res.success).toBe(true);
    expect(res.ids.sort()).toEqual(['blocked-by-me', 'blocks-me']);
    expect(getBlockedPairIds).toHaveBeenCalledWith('viewer-1');
  });

  test('deduplicates an id that appears in both directions', async () => {
    getBlockedPairIds.mockResolvedValue(new Set(['dup']));
    const res = await getUserService().getBlockedUserIds('viewer-2');
    expect(res.ids).toEqual(['dup']);
  });

  test('returns an empty set when the viewer has no edges', async () => {
    getBlockedPairIds.mockResolvedValue(new Set());
    const res = await getUserService().getBlockedUserIds('viewer-3');
    expect(res.ids).toEqual([]);
  });
});
