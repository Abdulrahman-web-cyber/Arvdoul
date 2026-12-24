// src/utils/mediaCache.js
//
// Bounded in-memory image URL & prefetch cache that respects device adaptive
// tuning (`maxCachedImages`: 30 Lite / 150 Standard), Data Saver, and the
// user's `messaging.mediaAutoDownload` preference.

import { getAdaptiveTuning, getDeviceCapabilities, isLiteModeEnabled } from './deviceCapabilities.js';

const loadedUrls = new Map(); // url -> { width, height, at }
const failedUrls = new Map(); // url -> failedAt
const inflightPrefetches = new Map(); // url -> Promise<boolean>

const FAILED_TTL_MS = 2 * 60 * 1000;

function resolveCapacity() {
  try {
    const tuning = getAdaptiveTuning();
    const cap = Number(tuning?.maxCachedImages);
    return Number.isFinite(cap) && cap > 0 ? cap : 150;
  } catch {
    return 150;
  }
}

function touchLru(url, meta = {}) {
  if (!url) return;
  if (loadedUrls.has(url)) {
    loadedUrls.delete(url);
  }
  loadedUrls.set(url, {
    width: meta.width || 0,
    height: meta.height || 0,
    at: Date.now(),
  });
  const limit = resolveCapacity();
  while (loadedUrls.size > limit) {
    const oldestKey = loadedUrls.keys().next().value;
    if (!oldestKey) break;
    loadedUrls.delete(oldestKey);
  }
}

export function isImageCached(url) {
  if (!url) return false;
  return loadedUrls.has(url);
}

export function isImageRecentlyFailed(url) {
  if (!url) return false;
  const at = failedUrls.get(url);
  if (!at) return false;
  if (Date.now() - at > FAILED_TTL_MS) {
    failedUrls.delete(url);
    return false;
  }
  return true;
}

export function markImageCached(url, meta) {
  if (!url) return;
  failedUrls.delete(url);
  touchLru(url, meta);
}

export function markImageFailed(url) {
  if (!url) return;
  loadedUrls.delete(url);
  failedUrls.set(url, Date.now());
  const limit = resolveCapacity();
  while (failedUrls.size > limit) {
    const oldest = failedUrls.keys().next().value;
    if (!oldest) break;
    failedUrls.delete(oldest);
  }
}

export function clearMediaCache() {
  loadedUrls.clear();
  failedUrls.clear();
  inflightPrefetches.clear();
}

export function getMediaCacheStats() {
  return {
    loadedCount: loadedUrls.size,
    failedCount: failedUrls.size,
    capacity: resolveCapacity(),
  };
}

export function shouldAutoPrefetchMedia(autoDownloadPref = 'always') {
  try {
    if (autoDownloadPref === 'never') return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    const caps = getDeviceCapabilities();
    if (caps?.saveData || isLiteModeEnabled()) return false;
    if (autoDownloadPref === 'wifi') {
      return caps?.networkQuality === 'good';
    }
    return true;
  } catch {
    return true;
  }
}

export function prefetchImage(url, { autoDownloadPref = 'always' } = {}) {
  if (!url || typeof window === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(false);
  }
  if (loadedUrls.has(url)) {
    touchLru(url, loadedUrls.get(url));
    return Promise.resolve(true);
  }
  if (isImageRecentlyFailed(url)) {
    return Promise.resolve(false);
  }
  if (!shouldAutoPrefetchMedia(autoDownloadPref)) {
    return Promise.resolve(false);
  }
  if (inflightPrefetches.has(url)) {
    return inflightPrefetches.get(url);
  }

  const promise = new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      markImageCached(url, { width: img.naturalWidth, height: img.naturalHeight });
      inflightPrefetches.delete(url);
      resolve(true);
    };
    img.onerror = () => {
      markImageFailed(url);
      inflightPrefetches.delete(url);
      resolve(false);
    };
    img.src = url;
  });

  inflightPrefetches.set(url, promise);
  return promise;
}

export function prefetchImages(urls = [], opts = {}) {
  if (!Array.isArray(urls) || urls.length === 0) return Promise.resolve([]);
  return Promise.all(urls.map((url) => prefetchImage(url, opts)));
}

if (typeof window !== 'undefined' && !window.__arvdoulMediaCacheSessionBound) {
  window.__arvdoulMediaCacheSessionBound = true;
  window.addEventListener('arvdoul:session-clear', () => clearMediaCache());
}
