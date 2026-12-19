// src/config/adsenseConfig.js
//
// Canonical Google AdSense governance configuration reader.
// Strictly environment-driven (no hardcoded publisher IDs or synthetic defaults).

const DEFAULT_HOST_ALLOWLIST = [
  'arvdoul-8057b.web.app',
  'arvdoul-8057b.firebaseapp.com',
  'arvdoul.com',
  'www.arvdoul.com',
  'localhost',
  '127.0.0.1',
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
  if (clean.startsWith('ca-pub-')) return clean.slice(3); // pub-...
  if (clean.startsWith('pub-')) return clean;
  return clean;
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
} = {}) {
  const env = readEnvMap();
  // Read canonical VITE_ADSENSE_* environment variables explicitly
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
    .filter(Boolean);
  const hostAllowlist = Array.from(new Set([...DEFAULT_HOST_ALLOWLIST, ...extraHosts]));

  const isBrowser = typeof window !== 'undefined';
  const hostname = isBrowser ? String(window.location?.hostname || '').trim().toLowerCase() : '';
  const hostAllowed =
    !hostname ||
    /^ais-(?:dev|pre)-ewysuhfqac5junoz7v4opx-148964734599\.europe-west2\.run\.app$/.test(hostname) ||
    hostAllowlist.some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`));

  let standalonePwa = false;
  if (isBrowser) {
    try {
      standalonePwa = Boolean(
        window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true
      );
    } catch {
      standalonePwa = false;
    }
  }

  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const resolvedSiteStatus = String(siteStatus || envSiteStatus || '').trim().toLowerCase();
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
