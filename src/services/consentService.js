import { logIgnored } from '../utils/logIgnored.js';
// src/services/consentService.js
//
// Persistent privacy & Google AdSense/UMP web consent state manager.
// Fails closed on UNKNOWN / EXPIRED / WITHDRAWN / REJECTED_ALL and
// enforces verified TCF purpose consent in EEA / UK / CH regions.

const CONSENT_STORAGE_KEY = 'arvdoul_consent_v1';

export const CONSENT_TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days

export const CONSENT_STATES = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  ACCEPTED_PERSONALIZED: 'ACCEPTED_PERSONALIZED',
  ACCEPTED_NON_PERSONALIZED: 'ACCEPTED_NON_PERSONALIZED',
  REJECTED_ALL: 'REJECTED_ALL',
  WITHDRAWN: 'WITHDRAWN',
  EXPIRED: 'EXPIRED',
  UNAVAILABLE: 'UNAVAILABLE',
});

export const CONSENT_REGION_MODES = Object.freeze({
  STANDARD: 'STANDARD',
  EEA_UK_CH_TCF_REQUIRED: 'EEA_UK_CH_TCF_REQUIRED',
  AUTO: 'AUTO',
});

const EEA_TIMEZONE_PREFIX = /^Europe\//i;

function readEnvRegionMode() {
  try {
    const viteVal =
      typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ADSENSE_CONSENT_REGION_MODE : undefined;
    const raw =
      viteVal ||
      (typeof process !== 'undefined' ? process.env?.VITE_ADSENSE_CONSENT_REGION_MODE : '') ||
      '';
    const norm = String(raw).trim().toUpperCase();
    if (!norm || norm === 'AUTO') return CONSENT_REGION_MODES.AUTO;
    if (norm === 'EEA_STRICT' || norm === 'STRICT' || norm === 'EEA_UK_CH_TCF_REQUIRED') {
      return CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED;
    }
    return CONSENT_REGION_MODES.STANDARD;
  } catch {
    return CONSENT_REGION_MODES.AUTO;
  }
}

function isStrictConsentRegion(mode) {
  const norm = String(mode || '').trim().toUpperCase();
  if (norm === CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED || norm === 'EEA_STRICT' || norm === 'STRICT') {
    return true;
  }
  if (norm === CONSENT_REGION_MODES.STANDARD || norm === 'GLOBAL_OPT_OUT' || norm === 'RELAXED') {
    return false;
  }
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
  } catch (error) { logIgnored('src/services/consentService.js:81')(error);
    // Ignore restricted storage errors
  }
}

function normalizeStoredStateName(rawState) {
  const s = String(rawState || 'UNKNOWN').trim().toUpperCase();
  if (s === 'ACCEPTED_ALL' || s === CONSENT_STATES.ACCEPTED_PERSONALIZED) {
    return CONSENT_STATES.ACCEPTED_PERSONALIZED;
  }
  if (s === 'ESSENTIAL_ONLY' || s === CONSENT_STATES.ACCEPTED_NON_PERSONALIZED) {
    return CONSENT_STATES.ACCEPTED_NON_PERSONALIZED;
  }
  if (s === CONSENT_STATES.REJECTED_ALL) return CONSENT_STATES.REJECTED_ALL;
  if (s === CONSENT_STATES.WITHDRAWN) return CONSENT_STATES.WITHDRAWN;
  if (s === CONSENT_STATES.EXPIRED) return CONSENT_STATES.EXPIRED;
  if (s === CONSENT_STATES.UNAVAILABLE) return CONSENT_STATES.UNAVAILABLE;
  return CONSENT_STATES.UNKNOWN;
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
      } catch (error) { logIgnored('src/services/consentService.js:111')(error);
        // Isolate subscriber errors
      }
    }
  }

  resetForTesting() {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(CONSENT_STORAGE_KEY);
      } catch (error) { logIgnored('src/services/consentService.js:121')(error);
        // Ignore storage errors in test teardown
      }
    }
    this._emit();
  }

  getState() {
    const stored = loadStoredState();
    if (!stored) return CONSENT_STATES.UNKNOWN;
    const normalized = normalizeStoredStateName(stored.state);
    if (normalized === CONSENT_STATES.UNKNOWN) return CONSENT_STATES.UNKNOWN;
    const updatedMs = Number(stored.updatedAtMs || Date.parse(stored.updatedAt || ''));
    if (Number.isFinite(updatedMs) && Date.now() - updatedMs > CONSENT_TTL_MS) {
      return CONSENT_STATES.EXPIRED;
    }
    return normalized;
  }

  getDecision({ regionMode: explicitRegionMode, tcfSignal } = {}) {
    const regionMode = explicitRegionMode || readEnvRegionMode();
    const requiresExplicitConsent = isStrictConsentRegion(regionMode);
    const stored = loadStoredState();
    const state = this.getState();
    const updatedAt = stored?.updatedAt || null;

    if (
      state === CONSENT_STATES.REJECTED_ALL ||
      state === CONSENT_STATES.WITHDRAWN ||
      state === CONSENT_STATES.EXPIRED ||
      state === CONSENT_STATES.UNAVAILABLE
    ) {
      return {
        state,
        canRequestAds: false,
        requestNonPersonalizedAds: 1,
        personalizedAds: false,
        personalized: false,
        analytics: false,
        regionMode,
        requiresExplicitConsent,
        bannerRequired: state === CONSENT_STATES.EXPIRED,
        updatedAt,
      };
    }

    if (requiresExplicitConsent) {
      const resolvedTcf =
        tcfSignal !== undefined
          ? tcfSignal
          : typeof window !== 'undefined'
            ? window.__arvdoulTcfConsent || null
            : null;
      const tcfValid = Boolean(
        resolvedTcf &&
          resolvedTcf.verified === true &&
          typeof resolvedTcf.tcString === 'string' &&
          resolvedTcf.tcString.trim() &&
          resolvedTcf.purpose1Consent === true
      );
      if (!tcfValid) {
        return {
          state: CONSENT_STATES.UNAVAILABLE,
          canRequestAds: false,
          reason: 'EEA_TCF_CONSENT_REQUIRED',
          requestNonPersonalizedAds: 1,
          personalizedAds: false,
          personalized: false,
          analytics: false,
          regionMode,
          requiresExplicitConsent: true,
          bannerRequired: state === CONSENT_STATES.UNKNOWN,
          updatedAt,
        };
      }
      const personalized = Boolean(resolvedTcf.personalizedAdsConsent);
      return {
        state: personalized ? CONSENT_STATES.ACCEPTED_PERSONALIZED : CONSENT_STATES.ACCEPTED_NON_PERSONALIZED,
        canRequestAds: true,
        requestNonPersonalizedAds: personalized ? 0 : 1,
        personalizedAds: personalized,
        personalized,
        analytics: Boolean(stored?.analytics),
        regionMode,
        requiresExplicitConsent: true,
        bannerRequired: false,
        updatedAt,
      };
    }

    if (state === CONSENT_STATES.ACCEPTED_PERSONALIZED) {
      return {
        state,
        canRequestAds: true,
        requestNonPersonalizedAds: 0,
        personalizedAds: true,
        personalized: true,
        analytics: stored?.analytics !== undefined ? Boolean(stored.analytics) : true,
        regionMode,
        requiresExplicitConsent: false,
        bannerRequired: false,
        updatedAt,
      };
    }

    if (state === CONSENT_STATES.ACCEPTED_NON_PERSONALIZED) {
      return {
        state,
        canRequestAds: true,
        requestNonPersonalizedAds: 1,
        personalizedAds: false,
        personalized: false,
        analytics: Boolean(stored?.analytics),
        regionMode,
        requiresExplicitConsent: false,
        bannerRequired: false,
        updatedAt,
      };
    }

    // Default UNKNOWN fails closed until user makes an explicit choice
    return {
      state: CONSENT_STATES.UNKNOWN,
      canRequestAds: false,
      requestNonPersonalizedAds: 1,
      personalizedAds: false,
      personalized: false,
      analytics: false,
      regionMode,
      requiresExplicitConsent,
      bannerRequired: typeof window !== 'undefined',
      updatedAt: null,
    };
  }

  acceptPersonalized({ analytics = true } = {}) {
    const now = Date.now();
    saveStoredState({
      state: CONSENT_STATES.ACCEPTED_PERSONALIZED,
      personalizedAds: true,
      nonPersonalizedAds: false,
      adStorageGranted: true,
      analytics: Boolean(analytics),
      updatedAtMs: now,
      updatedAt: new Date(now).toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  acceptNonPersonalized({ analytics = false } = {}) {
    const now = Date.now();
    saveStoredState({
      state: CONSENT_STATES.ACCEPTED_NON_PERSONALIZED,
      personalizedAds: false,
      nonPersonalizedAds: true,
      adStorageGranted: true,
      analytics: Boolean(analytics),
      updatedAtMs: now,
      updatedAt: new Date(now).toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  rejectAll() {
    const now = Date.now();
    saveStoredState({
      state: CONSENT_STATES.REJECTED_ALL,
      personalizedAds: false,
      nonPersonalizedAds: false,
      adStorageGranted: false,
      analytics: false,
      updatedAtMs: now,
      updatedAt: new Date(now).toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  withdraw() {
    const now = Date.now();
    saveStoredState({
      state: CONSENT_STATES.WITHDRAWN,
      personalizedAds: false,
      nonPersonalizedAds: false,
      adStorageGranted: false,
      analytics: false,
      updatedAtMs: now,
      updatedAt: new Date(now).toISOString(),
    });
    this._emit();
    return this.getDecision();
  }

  // Backward-compatible Context methods
  acceptAll() {
    return this.acceptPersonalized({ analytics: true });
  }

  acceptEssentialOnly() {
    return this.acceptNonPersonalized({ analytics: false });
  }

  savePreferences({ personalizedAds = false, analytics = false, adStorageGranted = true } = {}) {
    if (!adStorageGranted && !personalizedAds) {
      return this.rejectAll();
    }
    if (personalizedAds) {
      return this.acceptPersonalized({ analytics });
    }
    return this.acceptNonPersonalized({ analytics });
  }

  withdrawConsent() {
    return this.withdraw();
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
