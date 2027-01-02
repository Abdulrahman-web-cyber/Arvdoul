/**
 * The initial profile listener only needs Firestore. It must not wait for
 * Firebase Auth persistence (which can spend up to 1.5 s on IndexedDB) before
 * starting. Service methods still resolve Auth through initialize().
 */
import { jest } from '@jest/globals';

const actualFirestore = await import('firebase/firestore');

const fakeFirestore = { __name: 'firestore' };
let resolveAuth;
const authPromise = new Promise((resolve) => { resolveAuth = resolve; });
const getAuthInstance = jest.fn(() => authPromise);

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFirestoreInstance: jest.fn(async () => fakeFirestore),
  getAuthInstance,
  auth: { currentUser: null },
  db: fakeFirestore,
  storage: {},
  initializeFirebase: jest.fn(async () => {}),
  awaitFirebaseReady: jest.fn(async () => true),
  isFirebaseInitialized: jest.fn(() => true),
  FIREBASE_CONFIG: { projectId: 'test' },
}));
jest.unstable_mockModule('firebase/firestore', () => actualFirestore);

const { getUserService } = await import('../services/userService.js');

describe('userService Firestore-only initialization', () => {
  it('resolves Firestore without waiting for Auth persistence', async () => {
    const service = getUserService();
    service.initialized = false;
    service.firestore = null;
    service.auth = null;
    getAuthInstance.mockClear();

    const ready = service.ensureFirestoreReady();
    await expect(ready).resolves.toBe(fakeFirestore);
    expect(service.firestore).toBe(fakeFirestore);
    expect(getAuthInstance).not.toHaveBeenCalled();
  });

  it('initialize() still resolves the Auth handle for service methods', async () => {
    const service = getUserService();
    service.initialized = false;
    service.firestore = null;
    service.auth = null;
    getAuthInstance.mockClear();

    const init = service.initialize();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getAuthInstance).toHaveBeenCalledTimes(1);
    resolveAuth({ currentUser: { uid: 'viewer' } });
    await expect(init).resolves.toBe(fakeFirestore);
    expect(service.auth).toEqual({ currentUser: { uid: 'viewer' } });
  });
});
