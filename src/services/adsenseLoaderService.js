// src/services/adsenseLoaderService.js
//
// Idempotent Google AdSense <meta name="google-adsense-account"> tag manager
// and async script loader for pagead2.googlesyndication.com.

import { isHostAllowedForAdSense } from '../config/adsenseConfig.js';

const SCRIPT_ID = 'arvdoul-adsense-sdk';
const META_NAME = 'google-adsense-account';

class AdSenseLoaderService {
  constructor() {
    this._scriptPromises = new Map();
  }

  resetForTesting() {
    this._scriptPromises.clear();
  }

  syncVerificationMeta({ clientId, enabled = true, hostAllowed = true } = {}) {
    if (typeof document === 'undefined' || !document.head) return false;
    const existing = document.head.querySelector(`meta[name="${META_NAME}"]`);
    const cleanClient = String(clientId || '').trim();
    if (!enabled || !hostAllowed || !cleanClient) {
      if (existing) existing.remove();
      return false;
    }
    if (existing) {
      if (existing.getAttribute('content') !== cleanClient) {
        existing.setAttribute('content', cleanClient);
      }
      return true;
    }
    const meta = document.createElement('meta');
    meta.name = META_NAME;
    meta.content = cleanClient;
    document.head.appendChild(meta);
    return true;
  }

  syncPrivacyRequestFlag({ requestNonPersonalizedAds = false } = {}) {
    if (typeof window === 'undefined') return;
    window.adsbygoogle = window.adsbygoogle || [];
    window.adsbygoogle.requestNonPersonalizedAds = requestNonPersonalizedAds ? 1 : 0;
  }

  loadScript({ clientId, allowScriptLoad = false, requestNonPersonalizedAds = true, hostname } = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.resolve(false);
    }
    if (hostname && !isHostAllowedForAdSense(hostname)) {
      return Promise.resolve(false);
    }
    const cleanClient = String(clientId || '').trim();
    if (!allowScriptLoad || !cleanClient) {
      return Promise.resolve(false);
    }

    this.syncPrivacyRequestFlag({ requestNonPersonalizedAds });

    if (this._scriptPromises.has(cleanClient)) {
      return this._scriptPromises.get(cleanClient);
    }

    const expectedSrc = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(cleanClient)}`;
    const existing =
      document.getElementById(SCRIPT_ID) ||
      document.querySelector('script[data-arvdoul-adsense="1"]') ||
      document.querySelector(`script[src*="adsbygoogle.js?client=${encodeURIComponent(cleanClient)}"]`);
    if (existing && existing.getAttribute('data-loaded') === 'true') {
      return Promise.resolve(true);
    }

    const promise = new Promise((resolve) => {
      const script = existing || document.createElement('script');
      script.id = SCRIPT_ID;
      script.setAttribute('data-arvdoul-adsense', '1');
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.src = expectedSrc;
      const prevOnLoad = existing?.onload;
      const prevOnError = existing?.onerror;
      script.onload = (ev) => {
        script.setAttribute('data-loaded', 'true');
        if (typeof prevOnLoad === 'function') prevOnLoad.call(script, ev);
        resolve(true);
      };
      script.onerror = (ev) => {
        this._scriptPromises.delete(cleanClient);
        if (typeof prevOnError === 'function') prevOnError.call(script, ev);
        resolve(false);
      };
      if (!existing && document.head) {
        document.head.appendChild(script);
      } else if (!document.head) {
        resolve(false);
      }
    });

    this._scriptPromises.set(cleanClient, promise);
    return promise;
  }
}

export const adsenseLoaderService = new AdSenseLoaderService();
export default adsenseLoaderService;
