// src/services/consentService.js
//
// Fail-closed Consent & Privacy Governance Service for Arvdoul Web.
// Supports granular advertising consent (Personalized, Non-Personalized, Reject All),
// consent withdrawal, 180-day expiry, Nigeria NDPR/NDPA awareness, and strict
// EEA/UK/CH IAB TCF v2.2 (__tcfapi / Google Funding Choices) verification.

import { logIgnored } from '../utils/logIgnored.js';

export const CONSENT_STORAGE_KEY = 'arvdoul_consent_record_v1';
export const CONSENT_POLICY_VERSION = '2026-04-01';
export const CONSENT_TTL_MS = 180 * 24 * 60 * 60 * 1000;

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
  NIGERIA_NDPR: 'NIGERIA_NDPR',
  EEA_UK_CH_TCF_REQUIRED: 'EEA_UK_CH_TCF_REQUIRED',
});

const EEA_UK_CH_TIMEZONES = new Set([
  'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'Europe/Madrid',
  'Europe/Rome', 'Europe/Amsterdam', 'Europe/Brussels', 'Europe/Zurich', 'Europe/Vienna',
  'Europe/Stockholm', 'Europe/Oslo', 'Europe/Copenhagen', 'Europe/Helsinki', 'Europe/Warsaw',
  'Europe/Prague', 'Europe/Lisbon', 'Europe/Athens', 'Europe/Budapest', 'Europe/Bucharest',
  'Europe/Sofia', 'Europe/Zagreb', 'Europe/Ljubljana', 'Europe/Bratislava', 'Europe/Tallinn',
  'Europe/Riga', 'Europe/Vilnius', 'Europe/Luxembourg', 'Europe/Malta', 'Europe/Nicosia',
  'Atlantic/Reykjavik', 'Europe/Vaduz',
]);

function readEnv(key) {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key] !== undefined) {
      return String(import.meta.env[key] || '').trim();
    }
  } catch {
    // non-Vite runtime
  }
  try {
    if (typeof process !== 'undefined' && process.env && process.env[key] !== undefined) {
      return String(process.env[key] || '').trim();
    }
  } catch {
    // browser sandbox without process
  }
  return '';
}

export function resolveConsentRegionMode(overrideMode) {
  const candidate = String(overrideMode || readEnv('VITE_ADSENSE_CONSENT_REGION_MODE') || '')
    .trim()
    .toUpperCase();
  if (candidate && Object.values(CONSENT_REGION_MODES).includes(candidate)) {
    return candidate;
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (EEA_UK_CH_TIMEZONES.has(tz)) {
      return CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED;
    }
    if (tz === 'Africa/Lagos') {
      return CONSENT_REGION_MODES.NIGERIA_NDPR;
    }
  } catch {
    // Intl unavailable
  }
  return CONSENT_REGION_MODES.STANDARD;
}

function readTcfWindowSignal() {
  if (typeof window === 'undefined') return null;
  const record = window.__arvdoulTcfConsent || null;
  if (record && typeof record === 'object' && typeof record.tcString === 'string' && record.tcString.length > 0) {
    return record;
  }
  return null;
}

class ConsentService {
  constructor() {
    this._record = null;
    this._listeners = new Set();
    this._tcfInitialized = false;
    this._hydrated = false;
  }

  _ensureHydrated() {
    if (this._hydrated) return;
    this._hydrated = true;
    this._record = this._loadFromStorage();
  }

  _loadFromStorage() {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    try {
      const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      if (!Object.values(CONSENT_STATES).includes(parsed.state)) return null;
      return parsed;
    } catch (err) {
      logIgnored('consentService:loadStorage')(err);
      return null;
    }
  }

  _saveToStorage(record) {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      if (!record) {
        window.localStorage.removeItem(CONSENT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(record));
      }
    } catch (err) {
      logIgnored('consentService:saveStorage')(err);
    }
  }

  _notify() {
    const snapshot = this.getDecision();
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(snapshot);
      } catch (err) {
        logIgnored('consentService:notify')(err);
      }
    }
  }

  _setRecord(nextState, { source = 'user', tcfSignal = null } = {}) {
    const now = Date.now();
    const record = {
      state: nextState,
      policyVersion: CONSENT_POLICY_VERSION,
      updatedAt: now,
      expiresAt: now + CONSENT_TTL_MS,
      source,
      regionMode: resolveConsentRegionMode(),
      tcfVerified: Boolean(tcfSignal?.verified),
      tcfStringPresent: Boolean(tcfSignal?.tcString),
    };
    this._hydrated = true;
    this._record = record;
    this._saveToStorage(record);
    this._notify();
    return this.getDecision();
  }

  getRecord() {
    this._ensureHydrated();
    return this._record ? { ...this._record } : null;
  }

  getState() {
    this._ensureHydrated();
    const rec = this._record;
    if (!rec) return CONSENT_STATES.UNKNOWN;
    if (rec.policyVersion !== CONSENT_POLICY_VERSION) return CONSENT_STATES.EXPIRED;
    if (typeof rec.expiresAt === 'number' && Date.now() > rec.expiresAt) return CONSENT_STATES.EXPIRED;
    return rec.state || CONSENT_STATES.UNKNOWN;
  }

  getDecision(options = {}) {
    const regionMode = resolveConsentRegionMode(options.regionMode);
    const state = this.getState();
    const rec = this.getRecord();
    const tcfSignal = options.tcfSignal !== undefined ? options.tcfSignal : readTcfWindowSignal();

    if (regionMode === CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED) {
      const hasValidTcfStorageConsent = Boolean(
        tcfSignal &&
          tcfSignal.tcString &&
          tcfSignal.purpose1Consent === true &&
          (state === CONSENT_STATES.ACCEPTED_PERSONALIZED || state === CONSENT_STATES.ACCEPTED_NON_PERSONALIZED)
      );
      if (!hasValidTcfStorageConsent) {
        return {
          state: state === CONSENT_STATES.REJECTED_ALL || state === CONSENT_STATES.WITHDRAWN
            ? state
            : CONSENT_STATES.UNAVAILABLE,
          regionMode,
          canRequestAds: false,
          personalized: false,
          requestNonPersonalizedAds: 1,
          shouldPrompt: state === CONSENT_STATES.UNKNOWN || state === CONSENT_STATES.EXPIRED,
          reason: 'EEA_TCF_CONSENT_REQUIRED',
          policyVersion: rec?.policyVersion || CONSENT_POLICY_VERSION,
          updatedAt: rec?.updatedAt || null,
          expiresAt: rec?.expiresAt || null,
        };
      }
      const personalized =
        state === CONSENT_STATES.ACCEPTED_PERSONALIZED && tcfSignal.personalizedAdsConsent === true;
      return {
        state: personalized ? CONSENT_STATES.ACCEPTED_PERSONALIZED : CONSENT_STATES.ACCEPTED_NON_PERSONALIZED,
        regionMode,
        canRequestAds: true,
        personalized,
        requestNonPersonalizedAds: personalized ? 0 : 1,
        shouldPrompt: false,
        reason: personalized ? 'TCF_PERSONALIZED_GRANTED' : 'TCF_NON_PERSONALIZED_GRANTED',
        policyVersion: rec?.policyVersion || CONSENT_POLICY_VERSION,
        updatedAt: rec?.updatedAt || null,
        expiresAt: rec?.expiresAt || null,
      };
    }

    if (state === CONSENT_STATES.ACCEPTED_PERSONALIZED) {
      return {
        state,
        regionMode,
        canRequestAds: true,
        personalized: true,
        requestNonPersonalizedAds: 0,
        shouldPrompt: false,
        reason: 'CONSENT_PERSONALIZED_GRANTED',
        policyVersion: rec?.policyVersion || CONSENT_POLICY_VERSION,
        updatedAt: rec?.updatedAt || null,
        expiresAt: rec?.expiresAt || null,
      };
    }

    if (state === CONSENT_STATES.ACCEPTED_NON_PERSONALIZED) {
      return {
        state,
        regionMode,
        canRequestAds: true,
        personalized: false,
        requestNonPersonalizedAds: 1,
        shouldPrompt: false,
        reason: 'CONSENT_NON_PERSONALIZED_GRANTED',
        policyVersion: rec?.policyVersion || CONSENT_POLICY_VERSION,
        updatedAt: rec?.updatedAt || null,
        expiresAt: rec?.expiresAt || null,
      };
    }

    // Fail closed for UNKNOWN, EXPIRED, REJECTED_ALL, WITHDRAWN, UNAVAILABLE
    return {
      state,
      regionMode,
      canRequestAds: false,
      personalized: false,
      requestNonPersonalizedAds: 1,
      shouldPrompt: state === CONSENT_STATES.UNKNOWN || state === CONSENT_STATES.EXPIRED,
      reason: `CONSENT_${state}`,
      policyVersion: rec?.policyVersion || CONSENT_POLICY_VERSION,
      updatedAt: rec?.updatedAt || null,
      expiresAt: rec?.expiresAt || null,
    };
  }

  toAdRequestOptions(options = {}) {
    const decision = this.getDecision(options);
    return {
      canRequestAds: decision.canRequestAds,
      personalized: decision.personalized,
      requestNonPersonalizedAds: decision.requestNonPersonalizedAds,
      state: decision.state,
      regionMode: decision.regionMode,
      reason: decision.reason,
    };
  }

  acceptPersonalized({ source = 'banner' } = {}) {
    return this._setRecord(CONSENT_STATES.ACCEPTED_PERSONALIZED, { source });
  }

  acceptNonPersonalized({ source = 'banner' } = {}) {
    return this._setRecord(CONSENT_STATES.ACCEPTED_NON_PERSONALIZED, { source });
  }

  rejectAll({ source = 'banner' } = {}) {
    return this._setRecord(CONSENT_STATES.REJECTED_ALL, { source });
  }

  withdraw({ source = 'settings' } = {}) {
    return this._setRecord(CONSENT_STATES.WITHDRAWN, { source });
  }

  resetForTesting() {
    this._hydrated = true;
    this._record = null;
    this._tcfInitialized = false;
    this._saveToStorage(null);
    if (typeof window !== 'undefined' && window.__arvdoulTcfConsent) {
      delete window.__arvdoulTcfConsent;
    }
    this._notify();
  }

  syncTcfStatus() {
    if (typeof window === 'undefined' || typeof window.__tcfapi !== 'function') {
      return Promise.resolve(null);
    }
    if (this._tcfInitialized) {
      return Promise.resolve(readTcfWindowSignal());
    }
    this._tcfInitialized = true;
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const timer = setTimeout(() => done(null), 1500);
      try {
        window.__tcfapi('addEventListener', 2, (tcData, success) => {
          clearTimeout(timer);
          if (!success || !tcData) {
            done(null);
            return;
          }
          if (tcData.eventStatus === 'tcloaded' || tcData.eventStatus === 'useractioncomplete') {
            const p1 = tcData.purpose?.consents?.[1] === true;
            const p3 = tcData.purpose?.consents?.[3] === true;
            const p4 = tcData.purpose?.consents?.[4] === true;
            const tcfSignal = {
              verified: Boolean(tcData.tcString),
              tcString: tcData.tcString || '',
              purpose1Consent: p1,
              personalizedAdsConsent: Boolean(p1 && p3 && p4),
            };
            window.__arvdoulTcfConsent = tcfSignal;
            if (p1 && p3 && p4) {
              this._setRecord(CONSENT_STATES.ACCEPTED_PERSONALIZED, { source: 'cmp_tcf', tcfSignal });
            } else if (p1) {
              this._setRecord(CONSENT_STATES.ACCEPTED_NON_PERSONALIZED, { source: 'cmp_tcf', tcfSignal });
            } else {
              this._setRecord(CONSENT_STATES.REJECTED_ALL, { source: 'cmp_tcf', tcfSignal });
            }
            done(tcfSignal);
          }
        });
      } catch (err) {
        clearTimeout(timer);
        logIgnored('consentService:syncTcfStatus')(err);
        done(null);
      }
    });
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
