// src/services/adsenseLoaderService.js
//
// Idempotent, single-script Google AdSense loader & optional verification meta manager.
// Guarantees concurrency-safe injection, cleanup of mismatched script tags,
// NPA privacy flag synchronization, and strict suppression offline / standalone PWA / native.

import {
  isValidAdSenseClientId,
  isOfflineRuntime,
  isStandalonePwaRuntime,
  isNativeCapacitorRuntime,
  isHostAllowedForAdSense,
} from '../config/adsenseConfig.js';
import { logIgnored } from '../utils/logIgnored.js';

const SCRIPT_ATTR = 'data-arvdoul-adsense';
const SCRIPT_STATE_ATTR = 'data-arvdoul-adsense-state';
const META_NAME = 'google-adsense-account';
const META_MANAGED_ATTR = 'data-arvdoul-managed';

class AdSenseLoaderService {
  constructor() {
    this._scriptPromise = null;
    this._activeClientId = null;
  }

  syncVerificationMeta({ clientId, enabled = false, hostAllowed = true } = {}) {
    if (typeof document === 'undefined' || !document.head) return false;
    const existing = document.head.querySelector(`meta[name="${META_NAME}"]`);

    const canVerify =
      Boolean(enabled) &&
      Boolean(hostAllowed) &&
      isValidAdSenseClientId(clientId) &&
      !isStandalonePwaRuntime() &&
      !isNativeCapacitorRuntime();

    if (!canVerify) {
      if (existing && existing.getAttribute(META_MANAGED_ATTR) === '1') {
        existing.remove();
      }
      return false;
    }

    if (existing) {
      existing.setAttribute('content', clientId);
      existing.setAttribute(META_MANAGED_ATTR, '1');
      return true;
    }

    const meta = document.createElement('meta');
    meta.setAttribute('name', META_NAME);
    meta.setAttribute('content', clientId);
    meta.setAttribute(META_MANAGED_ATTR, '1');
    document.head.appendChild(meta);
    return true;
  }

  syncPrivacyRequestFlag({ requestNonPersonalizedAds = 1 } = {}) {
    if (typeof window === 'undefined') return;
    try {
      window.adsbygoogle = window.adsbygoogle || [];
      window.adsbygoogle.requestNonPersonalizedAds = requestNonPersonalizedAds ? 1 : 0;
    } catch (err) {
      logIgnored('adsenseLoaderService:syncPrivacyFlag')(err);
    }
  }

  loadScript({
    clientId,
    allowScriptLoad = false,
    requestNonPersonalizedAds = 1,
    hostname,
  } = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.resolve(false);
    }
    if (!allowScriptLoad) {
      return Promise.resolve(false);
    }
    if (!isValidAdSenseClientId(clientId)) {
      return Promise.resolve(false);
    }
    if (isOfflineRuntime() || isStandalonePwaRuntime() || isNativeCapacitorRuntime()) {
      return Promise.resolve(false);
    }
    const resolvedHost = hostname !== undefined ? hostname : window.location?.hostname || '';
    if (!isHostAllowedForAdSense(resolvedHost)) {
      return Promise.resolve(false);
    }

    this.syncPrivacyRequestFlag({ requestNonPersonalizedAds });

    if (this._scriptPromise && this._activeClientId === clientId) {
      return this._scriptPromise;
    }

    const existing = document.querySelector(`script[${SCRIPT_ATTR}="1"]`);
    if (existing) {
      const state = existing.getAttribute(SCRIPT_STATE_ATTR);
      const sameClient = !existing.src || existing.src.includes(`client=${encodeURIComponent(clientId)}`);
      if (sameClient && (state === 'loaded' || (Array.isArray(window.adsbygoogle) && existing.readyState === 'complete'))) {
        return Promise.resolve(true);
      }
      if (state === 'error' || !sameClient) {
        existing.remove();
      } else {
        this._activeClientId = clientId;
        this._scriptPromise = new Promise((resolve) => {
          existing.addEventListener('load', () => resolve(true), { once: true });
          existing.addEventListener('error', () => {
            this._scriptPromise = null;
            this._activeClientId = null;
            resolve(false);
          }, { once: true });
          setTimeout(() => {
            resolve(existing.getAttribute(SCRIPT_STATE_ATTR) === 'loaded');
          }, 3500);
        });
        return this._scriptPromise;
      }
    }

    this._activeClientId = clientId;
    this._scriptPromise = new Promise((resolve) => {
      try {
        const script = document.createElement('script');
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.setAttribute(SCRIPT_ATTR, '1');
        script.setAttribute(SCRIPT_STATE_ATTR, 'loading');
        script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
        script.onload = () => {
          script.setAttribute(SCRIPT_STATE_ATTR, 'loaded');
          resolve(true);
        };
        script.onerror = () => {
          script.setAttribute(SCRIPT_STATE_ATTR, 'error');
          this._scriptPromise = null;
          this._activeClientId = null;
          resolve(false);
        };
        document.head.appendChild(script);
      } catch (err) {
        logIgnored('adsenseLoaderService:injectScript')(err);
        this._scriptPromise = null;
        this._activeClientId = null;
        resolve(false);
      }
    });

    return this._scriptPromise;
  }

  resetForTesting() {
    this._scriptPromise = null;
    this._activeClientId = null;
    if (typeof document !== 'undefined') {
      document.querySelectorAll(`script[${SCRIPT_ATTR}="1"]`).forEach((el) => el.remove());
      document.querySelectorAll(`meta[name="${META_NAME}"][${META_MANAGED_ATTR}="1"]`).forEach((el) => el.remove());
    }
  }
}

export const adsenseLoaderService = new AdSenseLoaderService();
export default adsenseLoaderService;
