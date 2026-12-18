// src/config/adsenseConfig.js
//
// Canonical configuration, format validation, host allowlist, and runtime
// environment safety helpers for Google AdSense on Arvdoul Web.
// All unverified owner-supplied identifiers default to UNVERIFIED / disabled.

export const PUBLISHER_ID_REGEX = /^pub-\d{10,20}$/;
export const CLIENT_ID_REGEX = /^ca-pub-\d{10,20}$/;
export const SLOT_ID_REGEX = /^\d{6,20}$/;

// Owner-supplied unverified candidates (NEVER emitted as verified or ACTIVE unless explicitly approved)
export const OWNER_CANDIDATE_PUBLISHER_ID = 'pub-2170763830019780';
export const OWNER_CANDIDATE_CLIENT_ID = 'ca-pub-2170763830019780';
export const DEFAULT_PRIMARY_SITE_URL = 'https://arvdoul-8057b.web.app/';

export const DEFAULT_ALLOWED_HOSTS = Object.freeze([
  'arvdoul-8057b.web.app',
  'arvdoul-8057b.firebaseapp.com',
]);

export function readEnvValue(key) {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key] !== undefined) {
      return String(import.meta.env[key] || '').trim();
    }
  } catch {
    // non-Vite environment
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

export function isValidPublisherId(value) {
  return PUBLISHER_ID_REGEX.test(String(value || '').trim());
}

export function isValidAdSenseClientId(value) {
  return CLIENT_ID_REGEX.test(String(value || '').trim());
}

export function isValidAdSenseSlotId(value) {
  return SLOT_ID_REGEX.test(String(value || '').trim());
}

export function normalizeAdSenseClientId(value) {
  const raw = String(value || '').trim();
  if (CLIENT_ID_REGEX.test(raw)) return raw;
  if (PUBLISHER_ID_REGEX.test(raw)) return `ca-${raw}`;
  return '';
}

export function extractPublisherId(value) {
  const raw = String(value || '').trim();
  if (PUBLISHER_ID_REGEX.test(raw)) return raw;
  if (CLIENT_ID_REGEX.test(raw)) return raw.slice(3);
  return '';
}

export function doPublisherAndClientIdsMatch(publisherId, clientId) {
  const pub = String(publisherId || '').trim();
  const client = String(clientId || '').trim();
  if (!pub && !client) return false;
  if (pub && !isValidPublisherId(pub)) return false;
  if (client && !isValidAdSenseClientId(client)) return false;
  if (pub && client) {
    return client === `ca-${pub}`;
  }
  return true;
}

export function parseHostAllowlist(rawOverride) {
  const raw = String(rawOverride !== undefined ? rawOverride : readEnvValue('VITE_ADSENSE_HOST_ALLOWLIST')).trim();
  if (!raw) return DEFAULT_ALLOWED_HOSTS;
  const parsed = raw
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '')
        .replace(/:\d+$/, '')
    )
    .filter(Boolean);
  return parsed.length > 0 ? Object.freeze(Array.from(new Set(parsed))) : DEFAULT_ALLOWED_HOSTS;
}

export function isLocalOrEmulatorHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  return false;
}

export function isHostAllowedForAdSense(hostname, allowlistOverride) {
  const host = String(hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (!host || isLocalOrEmulatorHost(host)) return false;
  const allowlist = Array.isArray(allowlistOverride) ? allowlistOverride : parseHostAllowlist();
  return allowlist.includes(host);
}

export function isStandalonePwaRuntime() {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) {
      return true;
    }
    if (window.navigator?.standalone === true) {
      return true;
    }
  } catch {
    // matchMedia unavailable
  }
  return false;
}

export function isOfflineRuntime() {
  if (typeof navigator === 'undefined') return false;
  return navigator.onLine === false;
}

export function isNativeCapacitorRuntime() {
  if (typeof window === 'undefined') return false;
  const cap = window.Capacitor;
  if (!cap) return false;
  return typeof cap.isNativePlatform === 'function' ? cap.isNativePlatform() : false;
}

export function buildExpectedAdsTxtLine(publisherId) {
  const pub = extractPublisherId(publisherId);
  if (!isValidPublisherId(pub)) return '';
  return `google.com, ${pub}, DIRECT, f08c47fec0942fa0`;
}

export function readAdSenseGovernanceConfig(overrides = {}) {
  const publisherIdRaw = String(overrides.publisherId ?? readEnvValue('VITE_ADSENSE_PUBLISHER_ID')).trim();
  const clientIdRaw = String(overrides.clientId ?? readEnvValue('VITE_ADSENSE_CLIENT_ID')).trim();
  const clientId = clientIdRaw || (isValidPublisherId(publisherIdRaw) ? `ca-${publisherIdRaw}` : '');
  const publisherId = publisherIdRaw || extractPublisherId(clientId);

  const verificationEnabledRaw =
    overrides.verificationEnabled !== undefined
      ? String(overrides.verificationEnabled)
      : readEnvValue('VITE_ADSENSE_VERIFICATION_ENABLED') || readEnvValue('VITE_ADSENSE_VERIFICATION_MODE');

  const siteStatus = String(
    (overrides.siteStatus ?? readEnvValue('VITE_ADSENSE_SITE_STATUS')) || 'UNVERIFIED'
  )
    .trim()
    .toUpperCase();

  const hostname =
    overrides.hostname !== undefined
      ? String(overrides.hostname)
      : typeof window !== 'undefined' && window.location
        ? window.location.hostname
        : '';

  const allowlist = parseHostAllowlist(overrides.hostAllowlist);

  return {
    publisherId,
    clientId,
    idsMatch: doPublisherAndClientIdsMatch(publisherId, clientId),
    verificationEnabled: verificationEnabledRaw.trim().toLowerCase() === 'true',
    siteStatus,
    hostname,
    allowlist,
    hostAllowed: isHostAllowedForAdSense(hostname, allowlist),
    standalonePwa: overrides.standalonePwa !== undefined ? Boolean(overrides.standalonePwa) : isStandalonePwaRuntime(),
    offline: overrides.offline !== undefined ? Boolean(overrides.offline) : isOfflineRuntime(),
    nativeCapacitor: overrides.nativeCapacitor !== undefined ? Boolean(overrides.nativeCapacitor) : isNativeCapacitorRuntime(),
  };
}
