/**
 * src/__tests__/videoCursor.behavior.test.js
 *
 * Behavioural coverage for the composite Spark/video feed cursor. The token
 * must round-trip both source anchors so a merged feed resumes both queries,
 * and a missing anchor must stay null (never collapse to a bare id).
 *
 * @jest-environment node
 */

import { jest } from '@jest/globals';

const emptySnap = { docs: [], size: 0, empty: true, forEach: () => {} };
const noop = () => {};
const unsub = () => {};

const firestoreMock = {
  collection: () => ({}),
  collectionGroup: () => ({}),
  doc: (_db, coll, id) => ({ coll, id }),
  getDoc: async () => ({ exists: () => false, data: () => ({}) }),
  getDocs: async () => emptySnap,
  query: () => ({}),
  where: () => ({}),
  orderBy: () => ({}),
  limit: () => ({}),
  startAfter: () => ({}),
  startAt: () => ({}),
  documentId: () => ({}),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  addDoc: async () => ({ id: 'new' }),
  serverTimestamp: () => null,
  increment: (n) => n,
  arrayUnion: () => ({}),
  arrayRemove: () => ({}),
  runTransaction: async (_db, fn) => fn({ get: async () => ({ exists: () => false, data: () => ({}) }), set: noop, update: noop, delete: noop }),
  onSnapshot: () => unsub,
  getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
  Timestamp: { now: () => ({ toDate: () => new Date() }) },
};

jest.unstable_mockModule('firebase/firestore', () => firestoreMock);
jest.unstable_mockModule('firebase/auth', () => ({ getAuth: () => ({ currentUser: null }), onAuthStateChanged: () => unsub }));
jest.unstable_mockModule('firebase/storage', () => ({ getStorage: () => ({}), ref: () => ({}), getDownloadURL: async () => '', uploadBytesResumable: () => ({ on: noop }) }));
jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: async () => ({}),
  getAuthInstance: async () => ({ currentUser: null }),
  db: {},
  auth: { currentUser: null },
  storage: {},
}));
jest.unstable_mockModule('../utils/OfflineQueue.js', () => ({
  offlineQueue: { enqueue: async () => {}, process: async () => {} },
  OfflineQueue: class {},
}));

const { encodeVideoCursor, decodeVideoCursor } = await import('../services/videoService.js');

describe('video feed cursor codec', () => {
  test('carries both anchors and round-trips', () => {
    const token = encodeVideoCursor('post-1', 'video-9');
    expect(typeof token).toBe('string');
    expect(decodeVideoCursor(token)).toEqual({ postId: 'post-1', videoId: 'video-9' });
  });

  test('a single anchor stays a composite token with the other side null', () => {
    expect(decodeVideoCursor(encodeVideoCursor('post-1', null))).toEqual({ postId: 'post-1', videoId: null });
    expect(decodeVideoCursor(encodeVideoCursor(null, 'video-9'))).toEqual({ postId: null, videoId: 'video-9' });
  });

  test('no anchors yields no cursor', () => {
    expect(encodeVideoCursor(null, null)).toBeNull();
  });

  test('a malformed or foreign cursor decodes to null instead of throwing', () => {
    expect(decodeVideoCursor('not-a-cursor')).toBeNull();
    expect(decodeVideoCursor('vc:{bad json')).toBeNull();
    expect(decodeVideoCursor(undefined)).toBeNull();
  });
});
