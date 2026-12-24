import { useSyncExternalStore } from 'react';
import { getAdaptiveTuning, syncAdaptiveDocumentAttributes } from '../utils/deviceCapabilities.js';

const REDUCED_TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)';

export function resolveMaterialTier({ isLiteMode, enableBackdropBlur, reducedTransparency }) {
  if (reducedTransparency) return 'solid';
  if (isLiteMode || !enableBackdropBlur) return 'frosted';
  return 'liquid';
}

function readReducedTransparency() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(REDUCED_TRANSPARENCY_QUERY).matches;
}

function computeSnapshot() {
  const tuning = getAdaptiveTuning();
  const reducedTransparency = readReducedTransparency();
  const tier = resolveMaterialTier({
    isLiteMode: tuning.isLiteMode,
    enableBackdropBlur: tuning.enableBackdropBlur,
    reducedTransparency,
  });
  return Object.freeze({
    tier,
    isLiteMode: tuning.isLiteMode,
    motionEnabled: tuning.enableComplexMotion,
    autoplayVideo: tuning.autoplayVideo,
    blurEnabled: tuning.enableBackdropBlur && !reducedTransparency,
    reducedTransparency,
    overscanPx: tuning.overscanPx,
  });
}

// One shared material snapshot for every glass surface. A per-hook subscription
// meant every GlassCard/GlassButton opened its own matchMedia listener and
// localStorage read; a feed with dozens of cards paid that cost on every mount.
let snapshot = null;
let listeners = new Set();
let mediaQuery = null;
let mediaListener = null;

function ensureSnapshot() {
  if (!snapshot) snapshot = computeSnapshot();
  return snapshot;
}

function notify() {
  snapshot = computeSnapshot();
  syncAdaptiveDocumentAttributes(snapshot);
  for (const listener of listeners) listener();
}

function bind() {
  if (typeof window === 'undefined') return;
  syncAdaptiveDocumentAttributes(snapshot);
  window.addEventListener('arvdoul-litemode-change', notify);
  if (typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia(REDUCED_TRANSPARENCY_QUERY);
    mediaListener = () => notify();
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', mediaListener);
    } else {
      mediaQuery.addListener?.(mediaListener);
    }
  }
}

function unbind() {
  if (typeof window === 'undefined') return;
  window.removeEventListener('arvdoul-litemode-change', notify);
  if (mediaQuery) {
    if (typeof mediaQuery.removeEventListener === 'function') {
      mediaQuery.removeEventListener('change', mediaListener);
    } else {
      mediaQuery.removeListener?.(mediaListener);
    }
  }
  mediaQuery = null;
  mediaListener = null;
}

function subscribe(listener) {
  ensureSnapshot();
  listeners.add(listener);
  if (listeners.size === 1) bind();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unbind();
  };
}

function getSnapshot() {
  return ensureSnapshot();
}

export function useAdaptiveMaterial() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export default useAdaptiveMaterial;
