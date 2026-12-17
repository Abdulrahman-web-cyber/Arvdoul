// src/utils/qrPayload.js
// Validates and parses scanned or manually entered Arvdoul profile QR payloads.

const SAFE_HANDLE_RE = /^[a-zA-Z0-9_.-]{2,80}$/;

function cleanTarget(raw) {
  const cleaned = String(raw || '').trim().replace(/^@+/, '');
  if (!cleaned) return '';
  try {
    return decodeURIComponent(cleaned).trim().replace(/^@+/, '');
  } catch {
    return cleaned;
  }
}

export function parseQRPayload(rawInput) {
  if (typeof rawInput !== 'string') {
    return { ok: false, reason: 'invalid_type' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, reason: 'empty' };
  }

  if (/^(javascript|data|vbscript):/i.test(trimmed)) {
    return { ok: false, reason: 'unsafe_scheme' };
  }

  // JSON payload support (legacy or structured badges)
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      const candidate = cleanTarget(parsed?.username || parsed?.handle || parsed?.uid || parsed?.id || parsed?.target);
      if (candidate && SAFE_HANDLE_RE.test(candidate)) {
        return { ok: true, target: candidate };
      }
      return { ok: false, reason: 'invalid_payload' };
    } catch {
      return { ok: false, reason: 'malformed_json' };
    }
  }

  // Custom arvdoul:// scheme
  if (/^arvdoul:\/\//i.test(trimmed)) {
    const match = trimmed.match(/^arvdoul:\/\/(?:profile|passport|user)\/([^/?#]+)/i);
    const target = cleanTarget(match?.[1]);
    if (target && SAFE_HANDLE_RE.test(target)) {
      return { ok: true, target };
    }
    return { ok: false, reason: 'unrecognized_route' };
  }

  // Arvdoul Global Identity Matrix code (ARV-<uid>)
  if (/^ARV-/i.test(trimmed)) {
    const idPart = cleanTarget(trimmed.slice(4));
    if (idPart && SAFE_HANDLE_RE.test(idPart)) {
      return { ok: true, target: idPart };
    }
    return { ok: false, reason: 'invalid_global_id' };
  }

  // HTTP / HTTPS profile or passport link
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const host = url.hostname.toLowerCase();
      const currentHost =
        typeof window !== 'undefined' && window.location?.hostname
          ? window.location.hostname.toLowerCase()
          : '';
      const isTrustedHost =
        host === 'arvdoul.app' ||
        host.endsWith('.arvdoul.app') ||
        host.endsWith('.web.app') ||
        host.endsWith('.firebaseapp.com') ||
        host.endsWith('.run.app') ||
        host === 'localhost' ||
        host === '127.0.0.1' ||
        (currentHost && host === currentHost);

      if (!isTrustedHost) {
        return { ok: false, reason: 'external_url' };
      }

      const routeMatch = url.pathname.match(/^\/(?:profile|passport|u)\/([^/?#]+)/i);
      const target = cleanTarget(routeMatch?.[1]);
      if (target && SAFE_HANDLE_RE.test(target)) {
        return { ok: true, target };
      }
      return { ok: false, reason: 'unrecognized_route' };
    } catch {
      return { ok: false, reason: 'malformed_url' };
    }
  }

  // Direct handle or user ID
  const direct = cleanTarget(trimmed);
  if (direct && SAFE_HANDLE_RE.test(direct)) {
    return { ok: true, target: direct };
  }

  return { ok: false, reason: 'invalid_format' };
}

export function describeQRRejection(reason) {
  switch (reason) {
    case 'empty':
      return 'No QR data detected. Enter a username or align a code in the frame.';
    case 'unsafe_scheme':
      return 'Blocked an unsafe QR code link.';
    case 'external_url':
      return 'This QR code points outside Arvdoul and cannot be opened here.';
    case 'unrecognized_route':
      return 'This Arvdoul link does not point to a citizen profile.';
    case 'invalid_global_id':
      return 'The ARV global identity code appears incomplete.';
    case 'malformed_json':
    case 'malformed_url':
    case 'invalid_payload':
    case 'invalid_format':
    default:
      return 'Unrecognized QR code. Try a valid Arvdoul profile QR code or @username.';
  }
}

export default {
  parseQRPayload,
  describeQRRejection,
};
