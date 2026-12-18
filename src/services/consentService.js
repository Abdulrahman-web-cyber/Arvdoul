// src/services/consentService.js
//
// Persistent privacy & Google AdSense/UMP web consent state manager.
// Respects regional strict opt-in mode (EEA / UK / CH) vs global notice mode.

const CONSENT_STORAGE_KEY = 'arvdoul_consent_v1';

const EEA_TIMEZONE_PREFIX = /^Europe\//i;

function readRegionMode() {
  try {
    const viteVal =
      typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ADSENSE_CONSENT_REGION_MODE : undefined;
    const raw =
      viteVal ||
      (typeof process !== 'undefined' ? process.env?.VITE_ADSENSE_CONSENT_REGION_MODE : '') ||
      'auto';
    return String(raw).trim().toLowerCase() || 'auto';
  } catch {
    return 'auto';
  }
}

function isStrictConsentRegion(mode) {
  if (mode === 'eea_strict' || mode === 'strict') return true;
  if (mode === 'global_opt_out' || mode === 'relaxed') return false;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    return EEA_TIMEZONE_PREFIX.test(tz);
  } catch {
    return false;
  }
}

function loadStoredState() {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredState(payload) {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore restricted storage errors
  }
}

class ConsentService {
  constructor() {
    this._listeners = new Set();
  }

  _emit() {
    const decision = this.getDecision();
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(decision);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  getDecision() {
    const regionMode = readRegionMode();
    const requiresExplicitConsent = isStrictConsentRegion(regionMode);
    const stored = loadStoredState();
    const state = String(stored?.state || 'UNKNOWN').toUpperCase();

    if (state === 'ACCEPTED_ALL') {
      return {
        state,
        canRequestAds: true,
        requestNonPersonalizedAds: false,
        personalizedAds: true,
        analytics: true,
        regionMode,
        requiresExplicitConsent,
        bannerRequired: false,
        updatedAt: stored?.updatedAt || null,
      };
    }

    if (state === 'ESSENTIAL_ONLY') {
      return {
        state,
        canRequestAds: !requiresExplicitConsent,
        requestNonPersonalizedAds: true,
        personalizedAds: false,
        analytics: false,
        regionMode,
        requiresExplicitConsent,
        bannerRequired: false,
        updatedAt: stored?.updatedAt || null,
      };
    }

    if (state === 'CUSTOM') {
      const personalizedAds = Boolean(stored?.personalizedAds);
      const nonPersonalizedAllowed = stored?.nonPersonalizedAds !== false;
      const canRequestAds = personalizedAds || (nonPersonalizedAllowed && !requiresExplicitConsent) || Boolean(stored?.adStorageGranted);
      return {
        state,
        canRequestAds,
        requestNonPersonalizedAds: !personalizedAds,
        personalizedAds,
        analytics: Boolean(stored?.analytics),
        regionMode,
        requiresExplicitConsent,
        bannerRequired: false,
        updatedAt: stored?.updatedAt || null,
      };
    }

    if (state === 'WITHDRAWN') {
      return {
        state,
        canRequestAds: false,
        requestNonPersonalizedAds: true,
        personalizedAds: false,
        analytics: false,
        regionMode,
        requiresExplicitConsent,
        bannerRequired: false,
        updatedAt: stored?.updatedAt || null,
      };
    }

    // Default UNKNOWN state: fail closed in EEA strict mode; contextual non-personalized elsewhere until user acts
    return {
      state: 'UNKNOWN',
      canRequestAds: !requiresExplicitConsent,
      requestNonPersonalizedAds: true,
      personalizedAds: false,
      analytics: false,
      regionMode,
      requiresExplicitConsent,
      bannerRequired: requiresExplicitConsent || typeof window !== 'undefined',
      updatedAt: null,
    };
  }

  acceptAll() {
    saveStoredState({
      state: 'ACCEPTED_ALL',
      personalizedAds: true,
      nonPersonalizedAds: false,
      adStorageGranted: true,
      analytics: true,
      updatedAt: new Date().toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  acceptEssentialOnly() {
    saveStoredState({
      state: 'ESSENTIAL_ONLY',
      personalizedAds: false,
      nonPersonalizedAds: true,
      adStorageGranted: false,
      analytics: false,
      updatedAt: new Date().toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  savePreferences({ personalizedAds = false, analytics = false, adStorageGranted = true } = {}) {
    saveStoredState({
      state: 'CUSTOM',
      personalizedAds: Boolean(personalizedAds),
      nonPersonalizedAds: !personalizedAds,
      adStorageGranted: Boolean(adStorageGranted),
      analytics: Boolean(analytics),
      updatedAt: new Date().toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  withdrawConsent() {
    saveStoredState({
      state: 'WITHDRAWN',
      personalizedAds: false,
      nonPersonalizedAds: true,
      adStorageGranted: false,
      analytics: false,
      updatedAt: new Date().toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }
}

export const consentService = new ConsentService();
export default consentService;
