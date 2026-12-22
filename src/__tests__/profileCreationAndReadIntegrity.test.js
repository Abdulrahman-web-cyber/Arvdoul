/**
 * Profile creation retry + read integrity (Phase A1).
 *
 * Two contracts are pinned here:
 *  1. A failed profile read is not an absent profile. `getUserProfile` must
 *     reject with `profile/read-failed` when the caller opts into strict mode,
 *     so a transient network error cannot trigger profile re-creation.
 *  2. `createUserProfile`'s update branch must never rename an existing user or
 *     flip `isProfileComplete` back to true when the caller omits it.
 */

import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const docs = new Map();

const fakeFirestore = {
  doc: (_db, ...segments) => ({
    path: segments.join('/'),
    collection: segments[0],
    id: segments.length > 2 ? segments.slice(1).join('/') : segments[1],
  }),
  collection: (_db, name) => ({ name }),
  getDoc: async (ref) => {
    if (ref.collection === 'users' && ref.id === 'strict-target') {
      const err = new Error('network unavailable');
      err.code = 'unavailable';
      throw err;
    }
    const data = docs.get(`${ref.collection}/${ref.id}`);
    return { exists: () => data !== undefined, data: () => data, id: ref.id };
  },
  documentId: () => '__name__',
  getDocs: async () => ({ docs: [], size: 0, empty: true, forEach: () => {} }),
  enableIndexedDbPersistence: async () => ({}),
  serverTimestamp: () => ({ __ts: 1 }),
  Timestamp: { fromDate: (d) => ({ toDate: () => d }), now: () => ({ toDate: () => new Date() }) },
  addDoc: async () => ({ id: 'x' }),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  onSnapshot: (_ref, cb) => { cb({ exists: () => false, data: () => null }); return () => {}; },
  writeBatch: () => ({ set: () => {}, update: () => {}, delete: () => {}, commit: async () => {} }),
  runTransaction: async () => {},
  query: (colRef, ...constraints) => ({ colRef, constraints }),
  where: (field, op, value) => ({ field, op, value }),
  orderBy: () => ({}),
  limit: (n) => ({ limit: n }),
  increment: (n) => ({ __inc: n }),
  arrayUnion: (v) => ({ __union: v }),
  arrayRemove: (v) => ({ __remove: v }),
};

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: jest.fn(async () => fakeFirestore),
  getAuthInstance: jest.fn(async () => ({ currentUser: null })),
  auth: { currentUser: null },
  db: fakeFirestore,
  storage: {},
  initializeFirebase: jest.fn(async () => {}),
  awaitFirebaseReady: jest.fn(async () => true),
  isFirebaseInitialized: jest.fn(() => true),
  FIREBASE_CONFIG: { projectId: 'test' },
}));
jest.unstable_mockModule('firebase/firestore', () => fakeFirestore);

beforeEach(() => docs.clear());

describe('getUserProfile strict read', () => {
  it('rejects a transient read failure instead of returning null', async () => {
    const { getUserService } = await import('../services/userService.js');
    const svc = getUserService();
    svc.firestore = fakeFirestore;
    svc.initialized = true;
    svc.cache.clear();

    await expect(
      svc.getUserProfile('strict-target', 'strict-target', { forSelf: true, throwOnReadError: true })
    ).rejects.toMatchObject({ code: 'profile/read-failed' });
  });

  it('keeps the legacy null result when the caller does not opt in', async () => {
    const { getUserService } = await import('../services/userService.js');
    const svc = getUserService();
    svc.firestore = fakeFirestore;
    svc.initialized = true;
    svc.cache.clear();

    await expect(
      svc.getUserProfile('strict-target', 'strict-target', { forSelf: true })
    ).resolves.toBeNull();
  });
});

describe('createUserProfile update branch', () => {
  it('does not rename or re-complete an existing profile on a retry', () => {
    const source = readFileSync(path.join(__dirname, '../services/userService.js'), 'utf8');

    // Completion is monotonic: an existing `true` survives a stale payload.
    expect(source).toMatch(
      /const isComplete = Boolean\(existingData\.isProfileComplete\) \|\| profileData\.isProfileComplete === true/
    );
    expect(source).not.toMatch(/const isComplete = profileData\.isProfileComplete !== undefined/);

    // A retry must not rename the account; only an explicit opt-in (or a
    // legacy profile with no handle at all) writes `username`.
    expect(source).toMatch(/const allowExistingRename = profileData\.allowUsernameChange === true/);
    expect(source).toMatch(/if \(allowExistingRename \|\| !existingData\.username\)/);
    expect(source).not.toMatch(/if \(usernameProvided \|\| !existingData\.username\)/);

    // The effective handle is derived from the existing doc, not the generated fallback.
    expect(source).toMatch(/rawOldUsername \|\| username/);
    expect(source).toMatch(/resolvedUsername = effectiveUsername/);
  });

  it('lets SetupProfile apply the handle the user chose on the setup form', () => {
    const setup = readFileSync(path.join(__dirname, '../screens/SetupProfile.jsx'), 'utf8');
    expect((setup.match(/allowUsernameChange: true/g) || []).length).toBeGreaterThanOrEqual(2);
  });
});
