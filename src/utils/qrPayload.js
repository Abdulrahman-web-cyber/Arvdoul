/**
 * src/utils/qrPayload.js
 *
 * Strict parser for scanned QR codes & manual profile lookups so foreign URLs,
 * unsafe schemes, or malformed payloads cannot trigger unexpected navigation.
 */

const ALLOWED_SCHEMES = new Set(['http:', 'https:', 'arvdoul:']);
const ALLOWED_HOSTS = new Set([
  'arvdoul.app',
  'www.arvdoul.app',
  'arvdoul.com',
  'www.arvdoul.com',
  'localhost',
  '127.0.0.1',
]);

function getCurrentOriginHost() {
  try {
    if (typeof window !== 'undefined' && window.location?.hostname) {
      return String(window.location.hostname).toLowerCase();
    }
  } catch {
    // Ignore window access failures
  }
  return '';
}

function cleanTargetIdentifier(raw) {
  const trimmed = String(raw || '').trim().replace(/^@+/, '');
  if (!trimmed || trimmed.length > 128) return '';
  if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) return '';
  return trimmed;
}

export function parseQRPayload(rawValue) {
  if (typeof rawValue !== 'string') return { ok: false, reason: 'invalid_format' };
  const trimmed = rawValue.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };

  if (trimmed.startsWith('ARV-') && trimmed.length > 4) {
    const idTarget = cleanTargetIdentifier(trimmed.slice(4));
    return idTarget ? { ok: true, target: idTarget } : { ok: false, reason: 'invalid_format' };
  }

  if (/^(https?|arvdoul):\/\//i.test(trimmed) || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, reason: 'invalid_url' };
    }
    if (!ALLOWED_SCHEMES.has(parsed.protocol.toLowerCase())) {
      return { ok: false, reason: 'unsafe_scheme' };
    }
    const host = parsed.hostname.toLowerCase();
    const currentHost = getCurrentOriginHost();
    if (
      parsed.protocol.toLowerCase() !== 'arvdoul:' &&
      host &&
      host !== currentHost &&
      !ALLOWED_HOSTS.has(host) &&
      !host.endsWith('.arvdoul.app') &&
      !host.endsWith('.arvdoul.com')
    ) {
      return { ok: false, reason: 'foreign_url' };
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (parsed.protocol.toLowerCase() === 'arvdoul:') {
      const hostTarget = parsed.hostname && !['profile', 'passport', 'u', 'user'].includes(parsed.hostname.toLowerCase())
        ? parsed.hostname
        : segments[0];
      const target = cleanTargetIdentifier(segments[1] || hostTarget || '');
      return target ? { ok: true, target } : { ok: false, reason: 'unsupported_path' };
    }

    if (segments.length >= 2 && ['profile', 'passport', 'u', 'user'].includes(segments[0].toLowerCase())) {
      const target = cleanTargetIdentifier(decodeURIComponent(segments[1]));
      return target ? { ok: true, target } : { ok: false, reason: 'unsupported_path' };
    }
    if (segments.length === 1 && segments[0].startsWith('@')) {
      const target = cleanTargetIdentifier(decodeURIComponent(segments[0]));
      return target ? { ok: true, target } : { ok: false, reason: 'unsupported_path' };
    }
    return { ok: false, reason: 'unsupported_path' };
  }

  const direct = cleanTargetIdentifier(trimmed);
  if (direct && direct.length >= 2) {
    return { ok: true, target: direct };
  }
  return { ok: false, reason: 'invalid_format' };
}

export function describeQRRejection(reason) {
  switch (reason) {
    case 'empty':
      return 'Please enter or scan an Arvdoul QR code or @username.';
    case 'unsafe_scheme':
      return 'Unsupported link scheme. Only Arvdoul profile links are allowed.';
    case 'foreign_url':
      return 'That QR code belongs to an external site, not Arvdoul.';
    case 'unsupported_path':
      return 'That Arvdoul link does not point to a citizen profile.';
    case 'invalid_url':
      return 'Malformed QR URL.';
    default:
      return 'Unrecognized Arvdoul QR code or @username.';
  }
}

export default { parseQRPayload, describeQRRejection };
