import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import appletConfig from '../../firebase-applet-config.json' with { type: 'json' };

// Environment-overridable Firebase config. VITE_FIREBASE_* takes precedence
// (set in CI / .env); the single fallback source is firebase-applet-config.json.
// A Firebase web apiKey is a public client identifier, not a secret, but it
// must not be duplicated as a literal here — the committed applet config is the
// one place it lives, so it can never drift from the deployed project.
const FIREBASE_CONFIG = {
  apiKey: import.meta.env?.VITE_FIREBASE_API_KEY || appletConfig?.apiKey || "",
  authDomain: import.meta.env?.VITE_FIREBASE_AUTH_DOMAIN || appletConfig?.authDomain || "arvdoul-8057b.firebaseapp.com",
  databaseURL: import.meta.env?.VITE_FIREBASE_DATABASE_URL || `https://${appletConfig?.projectId || "arvdoul-8057b"}-default-rtdb.firebaseio.com`,
  projectId: import.meta.env?.VITE_FIREBASE_PROJECT_ID || appletConfig?.projectId || "arvdoul-8057b",
  storageBucket: import.meta.env?.VITE_FIREBASE_STORAGE_BUCKET || appletConfig?.storageBucket || "arvdoul-8057b.firebasestorage.app",
  messagingSenderId: import.meta.env?.VITE_FIREBASE_MESSAGING_SENDER_ID || appletConfig?.messagingSenderId || "892956185588",
  appId: import.meta.env?.VITE_FIREBASE_APP_ID || appletConfig?.appId || "1:892956185588:web:6bb72ad4459be7a86b9fa1",
  measurementId: import.meta.env?.VITE_FIREBASE_MEASUREMENT_ID || appletConfig?.measurementId || ""
};

const resolveFirestoreDatabaseId = () => {
  const configured = appletConfig?.firestoreDatabaseId;
  if (configured && configured !== '(default)' && !configured.startsWith('ai-studio-') && !configured.includes('22fc8386')) {
    return configured;
  }
  const envDbId = import.meta.env?.VITE_FIREBASE_DATABASE_ID;
  if (envDbId && envDbId !== '(default)' && !envDbId.startsWith('ai-studio-') && !envDbId.includes('22fc8386')) {
    return envDbId;
  }
  return '(default)';
};

const FIRESTORE_DATABASE_ID = resolveFirestoreDatabaseId();

// Several components import `db` / `auth` / `storage` as *live* SDK instances and
// use them synchronously (e.g. `collection(db, …)`, `signInWithPhoneNumber(auth, …)`).
// We initialize the app and these services eagerly at module load so those bindings
// are never `undefined`. `getFirestore(app)` / `getAuth(app)` / `getStorage(app)` are
// cached per-app, so these are the exact same instances the lazy manager returns below.
import { initializeApp as _fbInitializeApp, getApps as _fbGetApps, getApp as _fbGetApp } from 'firebase/app';
import {
  getFirestore as _fbGetFirestore,
  initializeFirestore as _fbInitializeFirestore,
  connectFirestoreEmulator as _fbConnectFirestoreEmulator,
  persistentLocalCache as _fbPersistentLocalCache,
  persistentMultipleTabManager as _fbPersistentMultipleTabManager,
} from 'firebase/firestore';
import {
  getAuth as _fbGetAuth,
  connectAuthEmulator as _fbConnectAuthEmulator,
  setPersistence as _fbSetPersistence,
  browserLocalPersistence as _fbBrowserLocalPersistence,
  browserSessionPersistence as _fbBrowserSessionPersistence,
} from 'firebase/auth';
import { getStorage as _fbGetStorage, connectStorageEmulator as _fbConnectStorageEmulator } from 'firebase/storage';
import { getDatabase as _fbGetDatabase, connectDatabaseEmulator as _fbConnectDatabaseEmulator } from 'firebase/database';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';
import { markAppMilestone, trackLoadSpan } from '../utils/devLoadDiagnostics.js';

const _fbApp = _fbGetApps().length ? _fbGetApp() : _fbInitializeApp(FIREBASE_CONFIG);

// Firestore is configured EXACTLY ONCE, here, with the multi-tab persistent
// cache. Doing it lazily inside each service was a race: a service that issued a
// read before another service enabled persistence got the memory cache, the six
// call sites disagreed on `synchronizeTabs`, and the deprecated
// `enableIndexedDbPersistence` throws if it runs after the instance has served a
// query. Configuring the cache at creation makes offline behaviour deterministic
// for every consumer. `initializeFirestore` throws if the instance already exists
// (double import / HMR), so fall back to `getFirestore`, which returns whatever
// instance is already cached for this app + database id.
function _createFirestore() {
  const dbId = FIRESTORE_DATABASE_ID;
  const useNamed = dbId && dbId !== '(default)';
  try {
    const settings = {
      localCache: _fbPersistentLocalCache({ tabManager: _fbPersistentMultipleTabManager() }),
    };
    return useNamed ? _fbInitializeFirestore(_fbApp, settings, dbId) : _fbInitializeFirestore(_fbApp, settings);
  } catch (_persistenceUnavailable) {
    // Restricted storage (private mode) or a pre-existing instance: fall back to
    // the SDK default cache rather than failing app bootstrap.
    return useNamed ? _fbGetFirestore(_fbApp, dbId) : _fbGetFirestore(_fbApp);
  }
}
export const db = _createFirestore();
export const auth = _fbGetAuth(_fbApp);
export const storage = _fbGetStorage(_fbApp);

// Emulator wiring is an explicit, development-only switch. A production build
// must never be able to redirect auth or data to a local process, even if a
// stray VITE_* value is present in the build environment.
const EMULATOR_ENABLED = Boolean(import.meta.env?.DEV)
  && ['1', 'true'].includes(String(import.meta.env?.VITE_FIREBASE_EMULATOR || '').toLowerCase());
const EMULATOR_HOST = import.meta.env?.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1';

if (EMULATOR_ENABLED) {
  try {
    _fbConnectAuthEmulator(auth, `http://${EMULATOR_HOST}:9099`, { disableWarnings: true });
    _fbConnectFirestoreEmulator(db, EMULATOR_HOST, 8080);
    _fbConnectStorageEmulator(storage, EMULATOR_HOST, 9199);
    _fbConnectDatabaseEmulator(_fbGetDatabase(_fbApp), EMULATOR_HOST, 9000);
  } catch (emulatorError) {
    __log.error('[Firebase] Emulator connection failed', { message: emulatorError?.message });
  }
}

if (typeof window !== 'undefined') {
  window._arvdoul_auth = auth;
}

// App Check attests that requests come from our own app before the backend
// accepts them. The reCAPTCHA site key is environment-supplied (never a
// committed literal); when it is absent we skip initialisation rather than
// silently shipping an unattested client. Enforcement is switched on in the
// Firebase console once tokens are observed in production.
const APP_CHECK_SITE_KEY = import.meta.env?.VITE_FIREBASE_APPCHECK_SITE_KEY || '';
export const appCheckEnabled = Boolean(APP_CHECK_SITE_KEY);
let appCheckInstancePromise = null;

if (typeof window !== 'undefined' && APP_CHECK_SITE_KEY) {
  appCheckInstancePromise = import('firebase/app-check')
    .then(({ initializeAppCheck, ReCaptchaV3Provider }) => initializeAppCheck(_fbApp, {
      provider: new ReCaptchaV3Provider(APP_CHECK_SITE_KEY),
      isTokenAutoRefreshEnabled: true,
    }))
    .catch((err) => {
      __log.error('[FirebaseAppCheck] initialization failed', { message: err?.message });
      appCheckInstancePromise = null;
      return null;
    });
}

/**
 * Returns the initialized App Check instance after the async SDK bootstrap.
 * Edge requests await this so the attestation token is attached before fetch.
 */
export async function getAppCheckInstance() {
  if (!appCheckInstancePromise) return null;
  return await appCheckInstancePromise;
}

// Persistence is part of auth bootstrap, not a fire-and-forget side effect.
// AuthService awaits this promise before consuming OAuth redirect results or
// installing AuthContext listeners. If local storage is unavailable, session
// persistence is the supported fallback; never silently race either operation.
let authPersistenceSettled = false;
export const authPersistenceReady = trackLoadSpan(
  {
    category: 'boot',
    label: 'Firebase Auth persistence',
    reason: 'Configuring IndexedDB / session persistence for Firebase Auth',
  },
  async () => {
    if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') return 'test';
    try {
      await _fbSetPersistence(auth, _fbBrowserLocalPersistence);
      return 'local';
    } catch (localError) {
      try {
        await _fbSetPersistence(auth, _fbBrowserSessionPersistence);
        return 'session';
      } catch (sessionError) {
        __log.warn('[FirebaseAuth] persistence unavailable', {
          local: localError?.code || localError?.message,
          session: sessionError?.code || sessionError?.message,
        });
        return 'none';
      }
    }
  }
).finally(() => {
  authPersistenceSettled = true;
  markAppMilestone('authPersistenceReady', 'Firebase Auth persistence configured');
});

try {
  if (!auth.settings) auth.settings = {};
  auth.settings.appVerificationDisabledForTesting = false;
  auth.languageCode = (typeof navigator !== 'undefined' && navigator.language) || 'en';
} catch (_eagerAuthErr) { logIgnored('src/firebase/firebase.js:131')(_eagerAuthErr);
  /* Auth settings are optional in restricted test/browser contexts. */
}

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function handleFirestoreError(error, operationType, path) {
  const user = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerIds: (user?.providerData || []).map((p) => p.providerId),
    },
    operationType,
    path,
  };
  __log.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isProbeOfflineError(error) {
  const msg = error instanceof Error ? error.message : String(error || '');
  const code = error?.code || '';
  return msg.includes('the client is offline') || code === 'unavailable';
}

export async function testConnection() {
  if (typeof window === 'undefined' || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')) {
    return true;
  }
  // Probe a user-readable document rather than admin-only `system_health/probe`
  // so non-admin clients do not hit permission-denied noise on startup.
  const uid = auth?.currentUser?.uid;
  if (!uid) return true;
  let reachable = true;
  try {
    const { doc, getDocFromServer } = await import('firebase/firestore');
    await getDocFromServer(doc(db, 'users', uid));
  } catch (error) {
    if (isProbeOfflineError(error)) {
      __log.error('Please check your Firebase configuration — Firestore client reported offline.');
      reachable = false;
    }
  }
  return reachable;
}

class UltimateFirebaseManager {
  constructor() {
    this._app = null;
    this._auth = null;
    this._firestore = null;
    this._storage = null;
    this._messaging = null;
    
    this._initialized = false;
    this._initializing = false;
    this._initPromise = null;
    
    this._services = {
      auth: null,
      firestore: null,
      storage: null,
      messaging: null
    };
    
    this._listeners = new Map();
    this._health = {
      status: 'initializing',
      startTime: Date.now(),
      services: {}
    };
    
  }

  async initialize() {
    if (this._initialized) {
      return this._app;
    }

    if (this._initializing) {
      return this._initPromise;
    }

    this._initializing = true;
    this._initPromise = (async () => {
      try {
        // Reuse the eager singleton initialized at module load so every caller
        // shares one app instance and deterministic multi-tab Firestore cache.
        this._app = _fbApp;
        this._auth = auth;
        this._firestore = db;
        this._storage = storage;
        this._initialized = true;
        this._initializing = false;
        this._health.status = 'healthy';
        return this._app;
      } catch (error) {
        this._initializing = false;
        __log.error('❌ Firebase initialization failed:', error);
        throw error;
      }
    })();

    return this._initPromise;
  }

  async getAuth() {
    if (!this._initialized) await this.initialize();
    if (!authPersistenceSettled) {
      await authPersistenceReady;
    }
    if (this._auth) {
      return this._auth;
    }

    try {
      this._auth = auth;
      return this._auth;
    } catch (error) {
      __log.error('❌ Failed to load Auth service:', error);
      throw error;
    }
  }

  async getFirestore() {
    if (!this._initialized) await this.initialize();
    if (this._firestore) return this._firestore;

    this._firestore = db;
    return this._firestore;
  }

  async getStorage() {
    if (!this._initialized) await this.initialize();
    if (this._storage) return this._storage;

    this._storage = storage;
    return this._storage;
  }

  async getStorageInstance() {
    return this.getStorage();
  }

  async getAuthInstance() {
    return this.getAuth();
  }

  async getFirestoreInstance() {
    return this.getFirestore();
  }

  async getMessaging() {
    if (!this._initialized) await this.initialize();

    if (this._messaging) return this._messaging;

    try {
      const messagingMod = await import('firebase/messaging');

      // `getMessaging()` performs its browser-support check in a FLOATING
      // promise (`isWindowSupported().then(() => { throw ... })`), so on any
      // browser without the required APIs (jsdom, older Safari/Firefox) the
      // error becomes an unhandled rejection instead of a catchable throw,
      // aborting unrelated code at random. Gate on `isSupported()` first so
      // `getMessaging()` is never called when it would throw.
      const supported = await messagingMod.isSupported();
      if (!supported) {
        throw new Error('FCM is not supported in this browser');
      }

      this._messaging = messagingMod.getMessaging(this._app);

      return this._messaging;

    } catch (error) {
      __log.error('❌ Failed to load Messaging service:', error);
      throw error;
    }
  }

  async getFunctions() {
    if (!this._initialized) await this.initialize();
    if (this._functions) return this._functions;
    try {
      const { getFunctions } = await import('firebase/functions');
      this._functions = getFunctions(this._app);
      return this._functions;
    } catch (error) {
      __log.error('❌ Failed to load Functions service:', error);
      throw error;
    }
  }

  async getAnalytics() {
    if (!this._initialized) await this.initialize();
    if (this._analytics !== undefined) return this._analytics;
    if (typeof window === 'undefined' || !FIREBASE_CONFIG.measurementId || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')) {
      this._analytics = null;
      return null;
    }
    try {
      const analyticsMod = await import('firebase/analytics');
      const supported = await analyticsMod.isSupported().catch(() => false);
      if (!supported) {
        this._analytics = null;
        return null;
      }
      this._analytics = analyticsMod.getAnalytics(this._app);
      return this._analytics;
    } catch (error) {
      __log.warn('⚠️ Firebase Analytics unavailable:', error?.message);
      this._analytics = null;
      return null;
    }
  }

  async getRemoteConfig() {
    if (!this._initialized) await this.initialize();
    if (this._remoteConfig !== undefined) return this._remoteConfig;
    if (typeof window === 'undefined' || (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test')) {
      this._remoteConfig = null;
      return null;
    }
    try {
      const rcMod = await import('firebase/remote-config');
      const rc = rcMod.getRemoteConfig(this._app);
      rc.settings = { minimumFetchIntervalMillis: 3600000, fetchTimeoutMillis: 5000 };
      await rcMod.fetchAndActivate(rc).catch(() => false);
      this._remoteConfig = rc;
      return this._remoteConfig;
    } catch (error) {
      __log.warn('⚠️ Firebase Remote Config unavailable:', error?.message);
      this._remoteConfig = null;
      return null;
    }
  }

  async awaitReady(timeout = 10000) {
    if (this._initialized) return true;

    if (this._initializing && this._initPromise) {
      return raceWithTimeout(
        this._initPromise.then(() => true),
        timeout,
        { timeoutError: 'Firebase initialization timeout' },
      );
    }

    return raceWithTimeout(
      this.initialize().then(() => true),
      timeout,
      { timeoutError: 'Firebase initialization timeout' },
    );
  }

  isReady() {
    return this._initialized;
  }

  getApp() {
    return this._app;
  }

  async cleanup() {
    // Firebase handles cleanup automatically in v9+
    this._auth = null;
    this._firestore = null;
    this._storage = null;
    this._messaging = null;
    this._analytics = undefined;
    this._remoteConfig = undefined;
  }
}

let managerInstance = null;

function getFirebaseManager() {
  if (!managerInstance) {
    managerInstance = new UltimateFirebaseManager();
  }
  return managerInstance;
}

async function getAuthInstance() {
  const manager = getFirebaseManager();
  return manager.getAuth();
}

async function getFirestoreInstance() {
  const manager = getFirebaseManager();
  return manager.getFirestore();
}

async function getStorageInstance() {
  const manager = getFirebaseManager();
  return manager.getStorage();
}

async function getMessagingInstance() {
  const manager = getFirebaseManager();
  return manager.getMessaging();
}

async function getFunctionsInstance() {
  const manager = getFirebaseManager();
  return manager.getFunctions();
}

async function getAnalyticsInstance() {
  const manager = getFirebaseManager();
  return manager.getAnalytics();
}

async function getRemoteConfigInstance() {
  const manager = getFirebaseManager();
  return manager.getRemoteConfig();
}

async function logAnalyticsEvent(eventName, params = {}) {
  if (!eventName || typeof window === 'undefined') return false;
  try {
    const analytics = await getAnalyticsInstance();
    if (!analytics) return false;
    const { logEvent } = await import('firebase/analytics');
    logEvent(analytics, eventName, params);
    return true;
  } catch {
    return false;
  }
}

async function initializeFirebase() {
  const manager = getFirebaseManager();
  return manager.initialize();
}

async function awaitFirebaseReady(timeout = 10000) {
  const manager = getFirebaseManager();
  return manager.awaitReady(timeout);
}

function isFirebaseInitialized() {
  const manager = getFirebaseManager();
  return manager.isReady();
}

export {
  getAuthInstance,
  getFirestoreInstance,
  getStorageInstance,
  getMessagingInstance,
  getFunctionsInstance,
  getAnalyticsInstance,
  getRemoteConfigInstance,
  logAnalyticsEvent,
  initializeFirebase,
  awaitFirebaseReady,
  isFirebaseInitialized,
  FIREBASE_CONFIG
};

export default getFirebaseManager();