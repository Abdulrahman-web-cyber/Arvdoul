import { setNetworkQuality } from './networkQuality.js';
import { logIgnored } from './logIgnored.js';
/**
 * Tailored for budget Android devices, high-latency networks, and data-saver mode.
 */

const LITE_MODE_STORAGE_KEY = 'arvdoul_lite_mode_preference';

/**
 * Reads browser hardware and network heuristics.
 */
export function getDeviceCapabilities() {
  if (typeof window === 'undefined') {
    setNetworkQuality('good');
    return {
      cores: 4,
      memoryGb: 4,
      saveData: false,
      effectiveType: '4g',
      prefersReducedMotion: false,
      isLowEndDevice: false,
      networkQuality: 'good',
    };
  }

  const nav = navigator || {};
  const conn = nav.connection || nav.mozConnection || nav.webkitConnection || {};

  const cores = nav.hardwareConcurrency || 4;
  const memoryGb = nav.deviceMemory || 4;
  const saveData = conn.saveData === true;
  const effectiveType = conn.effectiveType || '4g';
  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Determine if device is low-end hardware (including budget mobile devices)
  const isLowMemory = memoryGb <= 3;
  const isVeryLowCpu = cores <= 2;
  const isLowCpu = cores <= 4;
  const isSlowNetwork = effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g';

  // Safari does not expose deviceMemory, so the `4` default must not be read as
  // a real 4 GB budget phone: a 4-core iPhone would otherwise be forced into
  // Lite Mode (no autoplay, no blur) on every launch.
  const hasDeclaredMemory = Number.isFinite(Number(nav.deviceMemory)) && Number(nav.deviceMemory) > 0;
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(String(nav.userAgent || ''));
  const isBudgetMobile = isMobileUa && isLowCpu && hasDeclaredMemory && memoryGb <= 4;

  const isLowEndDevice =
    isLowMemory ||
    isVeryLowCpu ||
    isBudgetMobile ||
    (isLowCpu && isSlowNetwork) ||
    saveData;

  let networkQuality = 'good';
  if (effectiveType === 'slow-2g' || effectiveType === '2g') {
    networkQuality = 'poor';
  } else if (effectiveType === '3g') {
    networkQuality = 'moderate';
  }

  setNetworkQuality(networkQuality);

  return {
    cores,
    memoryGb,
    saveData,
    effectiveType,
    prefersReducedMotion,
    isLowEndDevice,
    networkQuality,
  };
}

/**
 * Check if the user has manually forced "Lite Mode" or if automatic low-end is active.
 */
export function isLiteModeEnabled() {
  try {
    const stored = localStorage.getItem(LITE_MODE_STORAGE_KEY);
    if (stored !== null) {
      return stored === 'true';
    }
  } catch (error) { logIgnored('src/utils/deviceCapabilities.js:79')(error);
    // Ignore localStorage errors
  }

  const caps = getDeviceCapabilities();
  return caps.isLowEndDevice;
}

/**
 * Synchronizes adaptive mode classes and data attributes onto `document.documentElement`
 * so global CSS rules (Lite Mode crisp surfaces, zero blur/shimmer/pulse) take effect immediately.
 */
export function syncAdaptiveDocumentAttributes(tuning = null) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const resolved = tuning || getAdaptiveTuning();
  const root = document.documentElement;
  const reducedTransparency =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
  const tier = reducedTransparency ? 'solid' : resolved.isLiteMode || !resolved.enableBackdropBlur ? 'frosted' : 'liquid';

  root.classList.toggle('arvdoul-lite-mode', Boolean(resolved.isLiteMode));
  root.setAttribute('data-lite-mode', resolved.isLiteMode ? 'true' : 'false');
  root.setAttribute('data-material-tier', tier);
  root.setAttribute('data-reduced-motion', resolved.enableComplexMotion ? 'false' : 'true');
}

/**
 * Sets user preference for Lite Mode.
 * @param {boolean|null} enabled - true to force lite, false to force standard, null to use auto.
 */
export function setLiteModePreference(enabled) {
  try {
    if (enabled === null) {
      localStorage.removeItem(LITE_MODE_STORAGE_KEY);
    } else {
      localStorage.setItem(LITE_MODE_STORAGE_KEY, String(enabled));
    }
    syncAdaptiveDocumentAttributes();
    window.dispatchEvent(new Event('arvdoul-litemode-change'));
  } catch (error) { logIgnored('src/utils/deviceCapabilities.js:120')(error);
    // Ignore
  }
}

/**
 * Returns performance-tailored tuning parameters for feeds, media and rendering.
 */
export function getAdaptiveTuning() {
  const isLite = isLiteModeEnabled();
  const caps = getDeviceCapabilities();

  return {
    isLiteMode: isLite,
    feedPageSize: isLite ? 10 : 25,
    maxCachedVideos: isLite ? 2 : 6,
    maxCachedImages: isLite ? 30 : 150,
    autoplayVideo: !isLite && !caps.saveData && caps.networkQuality === 'good',
    enableBackdropBlur: !isLite,
    enableComplexMotion: !isLite && !caps.prefersReducedMotion,
    virtualizationOverscan: isLite ? 2 : 5,
    overscanPx: isLite ? 60 : 150,
    networkQuality: caps.networkQuality,
    saveData: caps.saveData,
  };
}

export default {
  getDeviceCapabilities,
  isLiteModeEnabled,
  setLiteModePreference,
  syncAdaptiveDocumentAttributes,
  getAdaptiveTuning,
};
