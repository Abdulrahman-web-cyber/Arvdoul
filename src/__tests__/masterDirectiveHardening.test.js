/**
 * @jest-environment node
 */

import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const store = new Map();
const capturedQueries = [];
let adCallCount = 0;

const idOf = (key) => key.slice(key.indexOf('/') + 1);
const colOf = (key) => key.slice(0, key.indexOf('/'));

const mockAuth = { currentUser: { uid: 'viewer' } };

jest.unstable_mockModule('idb', () => ({
  deleteDB: async () => {},
  openDB: async () => ({
    transaction: () => ({
      objectStore: () => ({
        get: async () => null,
        put: async () => {},
        delete: async () => {},
        getAll: async () => [],
        getAllKeys: async () => [],
      }),
      done: Promise.resolve(),
    }),
    get: async () => null,
    put: async () => {},
    delete: async () => {},
    getAll: async () => [],
    getAllKeys: async () => [],
    clear: async () => {},
  }),
}));

jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {}, getPendingCount: async () => 0 },
  OfflineQueue: class {},
  QUEUE_DB: 'arvdoul_offline_queue',
}));

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => mockAuth,
  getStorageInstance: async () => ({}),
  db: {},
  auth: mockAuth,
  storage: {},
}));

jest.unstable_mockModule('firebase/remote-config', () => ({
  getRemoteConfig: () => ({}),
  getValue: () => ({ asString: () => '' }),
  fetchAndActivate: async () => false,
  setLogLevel: () => {},
}));

jest.unstable_mockModule('../services/callableService.js', () => ({
  FUNCTIONS: {
    ADD_COINS: 'addCoins',
    SPEND_COINS: 'spendCoins',
    TRANSFER_COINS: 'transferCoins',
    SEND_GIFT: 'sendGift',
    SEND_VIBE_GIFT: 'sendVibeGift',
    BOOST_POST: 'boostPost',
    REQUEST_WITHDRAWAL: 'requestWithdrawal',
    RECORD_AD_IMPRESSION: 'recordAdImpression',
    GET_SPONSORED_SEARCH_RESULT: 'getSponsoredSearchResult',
    GET_AD: 'getAd',
    WATCH_AD: 'watchAd',
    REPORT_AD: 'reportAd',
    PURCHASE_COINS: 'purchaseCoins',
    GET_SUBSCRIPTION_STATUS: 'getSubscriptionStatus',
    CREATE_SUBSCRIPTION: 'createSubscription',
    CANCEL_SUBSCRIPTION: 'cancelSubscription',
    GET_PAYOUT_SETTINGS: 'getPayoutSettings',
    CREATE_PAYOUT_ACCOUNT: 'createPayoutAccount',
  },
  callFunction: async () => ({}),
  makeCallable: (name) => async (payload) => {
    if (name === 'getAd') {
      adCallCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      return {
        data: {
          ad: { id: 'ad_home_1', title: 'Civic Boost', placements: [payload?.placement || 'home'] },
          cacheTTL: 60,
        },
      };
    }
    return { data: {} };
  },
}));

jest.unstable_mockModule('firebase/firestore', () => ({
  collection: (_db, name) => ({ __type: 'collection', name }),
  query: (ref, ...constraints) => ({ ...ref, constraints }),
  where: (field, op, value) => ({ __type: 'where', field, op, value }),
  orderBy: (field, order) => ({ __type: 'orderBy', field, order }),
  limit: (n) => ({ __type: 'limit', n }),
  startAfter: (c) => ({ __type: 'startAfter', c }),
  startAt: (c) => ({ __type: 'startAfter', c }),
  documentId: () => '__name__',
  getDocs: async (q) => {
    const constraints = q.constraints || [];
    capturedQueries.push({ name: q.name, constraints });
    const filters = constraints.filter((c) => c.__type === 'where');
    const order = constraints.find((c) => c.__type === 'orderBy');
    const cap = constraints.find((c) => c.__type === 'limit');

    let rows = [...store.entries()]
      .filter(([key]) => colOf(key) === q.name)
      .map(([key, data]) => ({ id: idOf(key), data }));

    rows = rows.filter((r) =>
      filters.every((f) => {
        if (f.op === 'in') {
          const values = Array.isArray(f.value) ? f.value : [f.value];
          return f.field === '__name__' ? values.includes(r.id) : values.includes(r.data[f.field]);
        }
        if (f.op === 'array-contains') {
          return Array.isArray(r.data[f.field]) && r.data[f.field].includes(f.value);
        }
        return r.data[f.field] === f.value;
      })
    );

    if (order) {
      const dir = String(order.order).toUpperCase() === 'DESC' || String(order.order).toUpperCase() === 'DESCENDING' ? -1 : 1;
      rows.sort((a, b) => (a.data[order.field] > b.data[order.field] ? dir : a.data[order.field] < b.data[order.field] ? -dir : 0));
    }
    if (cap) rows = rows.slice(0, cap.n);

    const docs = rows.map((r) => ({ id: r.id, data: () => r.data }));
    return { docs, forEach: (cb) => docs.forEach(cb), empty: docs.length === 0, size: docs.length };
  },
  doc: (_db, ...segments) => ({ path: segments.join('/'), collection: segments[0], id: segments.slice(1).join('/') }),
  getDoc: async (ref) => {
    const data = store.get(ref.path);
    return { exists: () => data !== undefined, data: () => data, id: ref.id };
  },
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  addDoc: async () => ({ id: 'x' }),
  serverTimestamp: () => '__ts__',
  runTransaction: async () => {},
  increment: (n) => n,
  arrayUnion: (...a) => a,
  arrayRemove: (...a) => a,
  writeBatch: () => ({ set() {}, update() {}, delete() {}, commit: async () => {} }),
  onSnapshot: () => () => {},
}));

let getSocialGraphService;
let getUserService;
let getMonetizationService;

beforeAll(async () => {
  ({ getSocialGraphService } = await import('../services/socialGraphService.js'));
  ({ getUserService } = await import('../services/userService.js'));
  ({ getMonetizationService } = await import('../services/monetizationService.js'));
});

beforeEach(() => {
  store.clear();
  capturedQueries.length = 0;
  adCallCount = 0;
  mockAuth.currentUser = { uid: 'viewer' };
  getSocialGraphService().clearCache();
});

afterAll(() => {
  getMonetizationService()?.destroy?.();
});

describe('master directive performance & caching hardening', () => {
  test('warmSessionSafetyGraph warms restricted edges so getRelationship incurs zero extra reads', async () => {
    const sg = getSocialGraphService();
    store.set('restricts/viewer_target', {
      restricterId: 'viewer',
      restrictedId: 'target',
      createdAt: 1000,
    });

    await sg.warmSessionSafetyGraph('viewer');
    const queriesDuringWarm = capturedQueries.length;
    expect(queriesDuringWarm).toBeGreaterThanOrEqual(4);

    capturedQueries.length = 0;
    const rel = await sg.getRelationship('viewer', 'target');
    expect(rel.isRestricted).toBe(true);
    // Warmed safety edges (blocked, blocked_by, muted, restricted) already sit in actorEdgeSetCache.
    const restrictQueriesAfter = capturedQueries.filter((q) => q.name === 'restricts');
    expect(restrictQueriesAfter.length).toBe(0);
  });

  test('listMutualConnections computes small-graph mutuals in memory without follow-in getEdgeSet scans', async () => {
    const sg = getSocialGraphService();
    // Alice follows Bob & Carol; Bob & Dave follow Alice => mutual is Bob only
    store.set('follows/alice_bob', { followerId: 'alice', followingId: 'bob', createdAt: 100 });
    store.set('follows/alice_carol', { followerId: 'alice', followingId: 'carol', createdAt: 90 });
    store.set('follows/bob_alice', { followerId: 'bob', followingId: 'alice', createdAt: 80 });
    store.set('follows/dave_alice', { followerId: 'dave', followingId: 'alice', createdAt: 70 });

    store.set('users/bob', { displayName: 'Bob Citizen', username: 'bob' });

    mockAuth.currentUser = { uid: 'alice' };
    const res = await sg.listMutualConnections('alice', { viewerId: 'alice', limit: 20 });
    expect(res.connections.map((c) => c.id || c.uid)).toEqual(['bob']);
    // Only 2 edge list queries (following + followers) — no follow_in chunked scans and no duplicate hydration follow queries
    const followQueries = capturedQueries.filter((q) => q.name === 'follows');
    expect(followQueries.length).toBe(2);
  });

  test('userService getFollowRequests and getFriendRequests deduplicate concurrent inflight reads', async () => {
    const us = getUserService();
    store.set('follow_requests/bob_alice', {
      fromUserId: 'bob',
      toUserId: 'alice',
      status: 'pending',
      createdAt: 200,
    });
    store.set('friend_requests/bob_alice', {
      fromUserId: 'bob',
      toUserId: 'alice',
      status: 'pending',
      createdAt: 200,
    });

    const [fl1, fl2, fr1, fr2] = await Promise.all([
      us.getFollowRequests('alice', { hydrateProfiles: false }),
      us.getFollowRequests('alice', { hydrateProfiles: false }),
      us.getFriendRequests('alice', 'received', { hydrateProfiles: false }),
      us.getFriendRequests('alice', 'received', { hydrateProfiles: false }),
    ]);
    expect(fl1.requests.length).toBe(1);
    expect(fl2.requests.length).toBe(1);
    expect(fr1.requests.length).toBe(1);
    expect(fr2.requests.length).toBe(1);
    expect(capturedQueries.filter((q) => q.name === 'follow_requests').length).toBe(1);
    expect(capturedQueries.filter((q) => q.name === 'friend_requests').length).toBe(1);
  });

  test('monetizationService.getAd deduplicates concurrent calls and serves cached ad inside TTL', async () => {
    const ms = getMonetizationService();
    const [a1, a2] = await Promise.all([
      ms.getAd('home', 'viewer_1'),
      ms.getAd('home', 'viewer_1'),
    ]);
    expect(a1?.id).toBe('ad_home_1');
    expect(a2?.id).toBe('ad_home_1');
    expect(adCallCount).toBe(1);

    const a3 = await ms.getAd('home', 'viewer_1');
    expect(a3?.id).toBe('ad_home_1');
    expect(adCallCount).toBe(1);
  });
});

describe('master directive media cleanup, playback, and boost safety guards', () => {
  test('functions/video.js cleans up rejected Mux duration assets and stuck uploads/storage files', () => {
    const videoFn = read('functions/video.js');
    expect(videoFn).toMatch(/rejectedDurationContext/);
    expect(videoFn).toMatch(/Video\.Assets\.delete\(rejectedDurationContext\.assetId\)/);
    expect(videoFn).toMatch(/exports\.detectStuckVideos[\s\S]*Video\.Uploads\.cancel\(data\.muxUploadId\)/);
    expect(videoFn).toMatch(/exports\.detectStuckVideos[\s\S]*Video\.Assets\.delete\(data\.muxAssetId\)/);
    expect(videoFn).toMatch(/exports\.detectStuckVideos[\s\S]*recordMediaCostEvent\(/);
    expect(videoFn).toMatch(/exports\.detectStuckVideos[\s\S]*admin\.storage\(\)\.bucket\(\)\.file\(data\.storagePath\)\.delete\(\)/);
  });

  test('VideoCard pauses on visibilitychange and useHlsVideo caps ABR on constrained/Data-Saver devices', () => {
    const cardSrc = read('src/components/Videos/VideoCard.jsx');
    const hlsSrc = read('src/hooks/useHlsVideo.js');
    const connSrc = read('src/screens/Profile/ConnectionsScreen.jsx');

    expect(cardSrc).toMatch(/document\.addEventListener\(['"]visibilitychange['"]/);
    expect(hlsSrc).toMatch(/resolveConstrainedAutoCap/);
    expect(hlsSrc).toMatch(/hls\.autoLevelCapping/);
    expect(connSrc).toMatch(/<SponsoredPostCard\s+placement=['"]explore['"]/);
  });

  test('functions/monetization.js boostPost enforces kill switch and blocks deleted or private posts', () => {
    const monFn = read('functions/monetization.js');
    const start = monFn.indexOf('exports.boostPost');
    const next = monFn.indexOf('exports.', start + 1);
    const body = monFn.slice(start, next === -1 ? undefined : next);

    expect(body).toMatch(/isFlagEnabled\(['"]ads\.campaign_delivery['"]\)/);
    expect(body).toMatch(/boostPostData\.isDeleted === true \|\| boostPostData\.status === ['"]deleted['"]/);
    expect(body).toMatch(/\(boostPostData\.visibility \|\| ['"]public['"]\) !== ['"]public['"]/);
    expect(body).toMatch(/boostPostData\.authorIsPrivate !== false/);
    const deleteGuardIdx = body.indexOf('Deleted posts cannot be boosted.');
    const privateGuardIdx = body.indexOf('Only public posts can be boosted.');
    const authorPrivateGuardIdx = body.indexOf('Posts from private accounts cannot be promoted.');
    const spendIdx = body.indexOf('spendPurchasedCoins(');
    expect(deleteGuardIdx).toBeGreaterThan(-1);
    expect(privateGuardIdx).toBeGreaterThan(-1);
    expect(authorPrivateGuardIdx).toBeGreaterThan(-1);
    expect(deleteGuardIdx).toBeLessThan(spendIdx);
    expect(privateGuardIdx).toBeLessThan(spendIdx);
    expect(authorPrivateGuardIdx).toBeLessThan(spendIdx);
  });
});
