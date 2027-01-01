// src/utils/shareUtils.js
//
// Canonical profile sharing. Every entry point (own profile, public profile,
// QR modal) resolves the same link and reuses one identity fallback chain so a
// shared URL always matches the profile it was shared from.

export const PROFILE_ORIGIN =
  typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://arvdoul.app';

/**
 * Resolves the public handle used in share links.
 * Prefers a real username; falls back to the user id so a link is still valid
 * for accounts that never chose one.
 */
export function getProfileHandle(profile) {
  if (typeof profile === 'string') {
    const trimmed = profile.trim();
    return trimmed;
  }
  const candidates = [profile?.username, profile?.handle];
  for (const raw of candidates) {
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value && !value.startsWith('user_') && value !== 'user' && value !== 'creator') {
      return value;
    }
  }
  return profile?.uid || profile?.id || '';
}

/** Builds the absolute public profile URL for a profile or user id. */
export function getProfileUrl(profile) {
  const handle = getProfileHandle(profile);
  return `${PROFILE_ORIGIN}/profile/${handle}`;
}

/** Builds the absolute public digital passport URL for a profile or user id. */
export function getPassportUrl(profile) {
  const handle = getProfileHandle(profile);
  return `${PROFILE_ORIGIN}/passport/${handle}`;
}

/** Builds the canonical signup referral URL for a profile or user id. */
export function getReferralUrl(profile, { origin = PROFILE_ORIGIN, code = null } = {}) {
  const id = typeof profile === 'string'
    ? profile.trim()
    : String(profile?.uid || profile?.id || '').trim();
  const referralCode = String(code || (typeof profile === 'object' ? profile?.referralCode : '') || '').trim();
  const value = referralCode || id;
  if (!value) throw new Error('A referrer id or code is required');
  return `${origin}/signup/step1?ref=${encodeURIComponent(value)}`;
}

/**
 * Builds the canonical absolute link for a post or Spark. A video opens in the
 * Sparks player, matching the route PostCard navigates to; every other post
 * opens its detail route. The id is encoded so a malformed document id can
 * never turn into a second path segment.
 */
export function getPostUrl(postId, { isVideo = false, canonicalPostId = null } = {}) {
  const id = String(canonicalPostId || postId || '').trim();
  if (!id) throw new Error('A post id is required');
  return `${PROFILE_ORIGIN}${isVideo ? '/sparks/' : '/post/'}${encodeURIComponent(id)}`;
}

/**
 * Stable human-readable identity code derived from the immutable user id.
 * Deterministic, so the same user always shows the same code.
 */
export function getGlobalIdentityCode(profile) {
  const id = typeof profile === 'string' ? profile.trim() : (profile?.uid || profile?.id || '');
  return id ? `ARV-${String(id)}` : '';
}

/**
 * Shares an arbitrary Arvdoul URL using the native share sheet when available,
 * otherwise copies the link to the clipboard.
 *
 * @returns {Promise<{shared: boolean, copied: boolean, cancelled: boolean, url: string}>}
 */
export async function shareUrl(url, { title, text } = {}) {
  const safeUrl = typeof url === 'string' ? url.trim() : '';
  if (!safeUrl) {
    throw new Error('A shareable URL is required');
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ ...(title ? { title } : {}), url: safeUrl, ...(text ? { text } : {}) });
      return { shared: true, copied: false, cancelled: false, url: safeUrl };
    } catch (error) {
      // The user dismissing the share sheet is not an error.
      if (error?.name === 'AbortError') {
        return { shared: false, copied: false, cancelled: true, url: safeUrl };
      }
    }
  }

  await copyToClipboard(safeUrl);
  return { shared: false, copied: true, cancelled: false, url: safeUrl };
}

/**
 * Shares a profile using the native share sheet when available, otherwise
 * copies the link to the clipboard.
 *
 * @returns {Promise<{shared: boolean, copied: boolean, cancelled: boolean, url: string}>}
 */
export async function shareProfile(profile, { title, text } = {}) {
  const url = getProfileUrl(profile);
  const shareTitle = title || `${profile?.displayName || 'Profile'} on Arvdoul`;
  return shareUrl(url, { title: shareTitle, text });
}

/** Copies text using the async clipboard API with an execCommand fallback. */
export async function copyToClipboard(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (!value) throw new Error('Nothing to copy');

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (error) {
      // Permission denial and insecure-context failures are common on mobile.
      // Fall through to the legacy path instead of reporting a false success.
      if (error?.name !== 'NotAllowedError' && error?.name !== 'SecurityError') throw error;
    }
  }

  if (typeof document !== 'undefined') {
    const el = document.createElement('textarea');
    el.value = value;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-1000px';
    el.style.opacity = '0';
    document.body.appendChild(el);
    try {
      el.select();
      el.setSelectionRange?.(0, value.length);
      const copied = document.execCommand?.('copy') === true;
      if (!copied) throw new Error('Clipboard write was rejected');
      return true;
    } finally {
      document.body.removeChild(el);
    }
  }

  throw new Error('Clipboard is not available in this environment');
}