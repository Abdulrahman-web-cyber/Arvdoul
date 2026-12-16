// src/utils/qrPayload.js
//
// One parser for every Arvdoul QR payload. It lived inside the scanner modal as
// a `useCallback`, so it could not be unit-tested and the generator had no way
// to prove it produced something the scanner accepts.

const ARVDOUL_HOSTS = [
  'arvdoul.app',
  'www.arvdoul.app',
  'arvdoul.com',
  'www.arvdoul.com',
];

const currentHost = () => {
  try {
    return typeof window !== 'undefined' ? window.location.host.toLowerCase() : '';
  } catch {
    return '';
  }
};

export const isArvdoulHost = (host) => {
  const clean = String(host || '').toLowerCase();
  if (!clean) return false;
  if (ARVDOUL_HOSTS.includes(clean)) return true;
  if (clean === currentHost()) return true;
  // Firebase preview / hosting subdomains of this project.
  return /(^|\.)arvdoul(-[a-z0-9]+)?\.(web\.app|firebaseapp\.com)$/.test(clean);
};

const stripHandle = (value) => {
  let out = String(value || '').trim();
  try {
    out = decodeURIComponent(out);
  } catch {
    // Malformed percent-encoding: keep the raw value.
  }
  return out.replace(/^@/, '').trim();
};

/**
 * Parse a scanned string into an Arvdoul target.
 *
 * Returns `{ ok: true, target, kind }` when the payload is an Arvdoul
 * reference, and `{ ok: false, reason }` otherwise. A caller must not navigate
 * on `ok: false` — an unrecognised QR is not a username, and a link to another
 * host is not an Arvdoul profile.
 */
export function parseQRPayload(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return { ok: false, reason: 'empty' };

  // 1. Absolute links: only an Arvdoul host may drive in-app navigation.
  const absolute = text.match(/^https?:\/\//i);
  if (absolute) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return { ok: false, reason: 'malformed_url' };
    }
    if (!isArvdoulHost(url.hostname)) return { ok: false, reason: 'foreign_link' };

    const routeMatch = url.pathname.match(/^\/(?:profile(?:\/public)?|passport|u)\/([^/]+)\/?$/i);
    if (routeMatch && routeMatch[1] && routeMatch[1].toLowerCase() !== 'public') {
      return { ok: true, target: stripHandle(routeMatch[1]), kind: 'route' };
    }
    const uid = url.searchParams.get('uid') || url.searchParams.get('u');
    if (uid) return { ok: true, target: stripHandle(uid), kind: 'query' };
    // A same-origin link with a hash route (#/profile/:id).
    const hashMatch = url.hash.match(/\/(?:profile(?:\/public)?|passport|u)\/([^?&#/]+)/i);
    if (hashMatch && hashMatch[1]) {
      return { ok: true, target: stripHandle(hashMatch[1]), kind: 'route' };
    }
    return { ok: false, reason: 'no_profile_route' };
  }

  // 2. App deep links: arvdoul://user|profile|passport/<id>
  const deepLink = text.match(/^arvdoul:\/\/(?:user|profile|passport)\/([^?&#/]+)/i);
  if (deepLink && deepLink[1]) {
    return { ok: true, target: stripHandle(deepLink[1]), kind: 'deeplink' };
  }

  // 3. Relative route: /profile/:id, /u/:id, /passport/:id
  const routeMatch = text.match(/^\/(?:profile(?:\/public)?|passport|u)\/([^?&#/]+)\/?$/i);
  if (routeMatch && routeMatch[1] && routeMatch[1].toLowerCase() !== 'public') {
    return { ok: true, target: stripHandle(routeMatch[1]), kind: 'route' };
  }

  // 4. Global ARV identifier: ARV-XYZ123
  const arvMatch = text.match(/^ARV-([a-zA-Z0-9_-]{3,64})$/i);
  if (arvMatch && arvMatch[1]) {
    return { ok: true, target: arvMatch[1], kind: 'code' };
  }

  // 5. Explicit handle: @name
  if (/^@[a-zA-Z0-9_.-]{2,64}$/.test(text)) {
    return { ok: true, target: stripHandle(text), kind: 'handle' };
  }

  // A bare token is ambiguous: it could be a username, or a random QR (a ticket,
  // a WiFi password, a URL-less string). Accept it only as a *candidate* and let
  // the caller resolve it against the directory before navigating.
  if (/^[a-zA-Z0-9_.-]{3,64}$/.test(text)) {
    return { ok: true, target: text, kind: 'bare', unverified: true };
  }

  return { ok: false, reason: 'not_arvdoul' };
}

/** Human-readable reason for a rejected payload, shown while scanning continues. */
export function describeQRRejection(reason) {
  switch (reason) {
    case 'foreign_link':
      return 'That QR links to another site — Arvdoul codes only.';
    case 'not_arvdoul':
    case 'no_profile_route':
      return "That's not an Arvdoul code.";
    case 'empty':
      return 'Nothing was scanned.';
    default:
      return "That QR code couldn't be read.";
  }
}

export default { parseQRPayload, describeQRRejection, isArvdoulHost };
