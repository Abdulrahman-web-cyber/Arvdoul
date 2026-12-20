// src/config/adsenseConfig.js
//
// Canonical Google AdSense governance configuration reader & ID/host validator.
// Strictly environment-driven (no hardcoded active credentials; candidate constants
// are exported solely for format validation and tests).

export const OWNER_CANDIDATE_PUBLISHER_ID = 'pub-2170763830019780';
export const OWNER_CANDIDATE_CLIENT_ID = 'ca-pub-2170763830019780';

const DEFAULT_PRODUCTION_HOST_ALLOWLIST = [
  'arvdoul-8057b.web.app',
  'arvdoul-8057b.firebaseapp.com',
  'arvdoul.com',
  'www.arvdoul.com',
];

function readEnvMap() {
  try {
    return (typeof import.meta !== 'undefined' && import.meta.env) || {};
  } catch {
    return {};
  }
}

function readEnv(key, env) {
  const fromVite = env?.[key];
  if (fromVite !== undefined && fromVite !== null && String(fromVite).trim() !== '') {
    return String(fromVite).trim();
  }
  if (typeof process !== 'undefined' && process.env?.[key]) {
    return String(process.env[key]).trim();
  }
  return '';
}

function extractPublisherDigits(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.startsWith('ca-pub-')) return clean.slice(3);
  if (clean.startsWith('pub-')) return clean;
  return clean;
}

export function isValidPublisherId(id) {
  return /^pub-\d{16}$/.test(String(id || '').trim());
}

export function isValidAdSenseClientId(id) {
  return /^ca-pub-\d{16}$/.test(String(id || '').trim());
}

export function isValidAdSenseSlotId(id) {
  return /^\d{6,20}$/.test(String(id || '').trim());
}

export function doPublisherAndClientIdsMatch(publisherId, clientId) {
  const pub = String(publisherId || '').trim();
  const client = String(clientId || '').trim();
  if (!isValidPublisherId(pub) || !isValidAdSenseClientId(client)) return false;
  return extractPublisherDigits(client) === extractPublisherDigits(pub);
}

export function isLocalOrEmulatorHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0') {
    return true;
  }
  return host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost');
}

export function isHostAllowedForAdSense(hostname, allowlist = DEFAULT_PRODUCTION_HOST_ALLOWLIST) {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host || isLocalOrEmulatorHost(host)) return false;
  const list = Array.isArray(allowlist) && allowlist.length > 0 ? allowlist : DEFAULT_PRODUCTION_HOST_ALLOWLIST;
  const previewAllowed = /^ais-(?:dev|pre)-ewysuhfqac5junoz7v4opx-148964734599\.europe-west2\.run\.app$/.test(host);
  if (previewAllowed) return true;
  return list.some((allowed) => {
    const cleanAllowed = String(allowed || '').trim().toLowerCase();
    if (!cleanAllowed || isLocalOrEmulatorHost(cleanAllowed)) return false;
    return host === cleanAllowed || host.endsWith(`.${cleanAllowed}`);
  });
}

export function buildExpectedAdsTxtLine(publisherId) {
  const clean = String(publisherId || '').trim();
  const normalized = clean.startsWith('ca-pub-') ? clean.slice(3) : clean;
  if (!isValidPublisherId(normalized)) return '';
  return `google.com, ${normalized}, DIRECT, f08c47fec0942fa0`;
}

export function normalizeAdSenseClientId(rawClient, rawPublisher) {
  const c = String(rawClient || '').trim();
  if (c) return c.startsWith('pub-') ? `ca-${c}` : c;
  const p = String(rawPublisher || '').trim();
  if (!p) return '';
  return p.startsWith('ca-pub-') ? p : p.startsWith('pub-') ? `ca-${p}` : `ca-pub-${p}`;
}

export function readAdSenseGovernanceConfig({
  clientId,
  publisherId,
  siteStatus,
  verificationEnabled,
  hostname: overrideHostname,
  standalonePwa: overrideStandalonePwa,
  offline: overrideOffline,
} = {}) {
  const env = readEnvMap();
  const envClientId = readEnv('VITE_ADSENSE_CLIENT_ID', env);
  const envPublisherId = readEnv('VITE_ADSENSE_PUBLISHER_ID', env);
  const envSiteStatus = readEnv('VITE_ADSENSE_SITE_STATUS', env);
  const envVerifEnabled = readEnv('VITE_ADSENSE_VERIFICATION_ENABLED', env);
  const envVerifMode = readEnv('VITE_ADSENSE_VERIFICATION_MODE', env);
  const envAllowlistRaw = readEnv('VITE_ADSENSE_HOST_ALLOWLIST', env);

  const resolvedPublisherId = String(publisherId || envPublisherId || '').trim();
  const resolvedClientId = normalizeAdSenseClientId(clientId || envClientId, resolvedPublisherId);

  let idsMatch = Boolean(resolvedClientId);
  if (resolvedClientId && resolvedPublisherId) {
    idsMatch = extractPublisherDigits(resolvedClientId) === extractPublisherDigits(resolvedPublisherId);
  }

  const extraHosts = envAllowlistRaw
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => Boolean(h) && !isLocalOrEmulatorHost(h));
  const hostAllowlist = Array.from(new Set([...DEFAULT_PRODUCTION_HOST_ALLOWLIST, ...extraHosts]));

  const isBrowser = typeof window !== 'undefined';
  const hostname = String(
    overrideHostname !== undefined
      ? overrideHostname
      : isBrowser
        ? window.location?.hostname || ''
        : ''
  )
    .trim()
    .toLowerCase();

  const hostAllowed = hostname
    ? isHostAllowedForAdSense(hostname, hostAllowlist)
    : !isBrowser;

  let standalonePwa = Boolean(overrideStandalonePwa);
  if (overrideStandalonePwa === undefined && isBrowser) {
    try {
      standalonePwa = Boolean(
        window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true
      );
    } catch {
      standalonePwa = false;
    }
  }

  const offline =
    overrideOffline !== undefined
      ? Boolean(overrideOffline)
      : typeof navigator !== 'undefined' && navigator.onLine === false;

  const rawStatus = String(siteStatus || envSiteStatus || '').trim();
  const resolvedSiteStatus = rawStatus ? rawStatus.toUpperCase() : 'UNVERIFIED';
  const resolvedVerificationMode = String(envVerifMode || (envVerifEnabled === 'true' ? 'meta_and_script' : '')).trim();
  const resolvedVerificationEnabled =
    verificationEnabled !== undefined
      ? Boolean(verificationEnabled)
      : envVerifEnabled === 'true' || Boolean(resolvedVerificationMode && resolvedVerificationMode !== 'disabled');

  return {
    clientId: resolvedClientId,
    publisherId: resolvedPublisherId || extractPublisherDigits(resolvedClientId),
    idsMatch,
    siteStatus: resolvedSiteStatus,
    verificationEnabled: resolvedVerificationEnabled,
    verificationMode: resolvedVerificationMode,
    hostAllowlist,
    hostAllowed,
    standalonePwa,
    offline,
    hostname,
  };
}

export default readAdSenseGovernanceConfig;
