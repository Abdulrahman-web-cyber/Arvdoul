// src/utils/postLifecycle.js
//
// Post expiry is a read-time gate, not a display preference. The composer's
// "Auto-Archive / Expiration Date" writes `expiresAt`; server post access
// (`functions/postAccess.js`) already treats a past value as "not found", so
// every client read path must apply the same rule or an expired post remains
// visible in feeds/profile/search while its detail page 404s.

export function toExpiryMillis(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // Algolia/Firestore export paths may serialize a timestamp as epoch
    // seconds; values below this floor are seconds, not milliseconds.
    return value > 0 && value < 1e12 ? value * 1000 : value;
  }
  if (typeof value?.toMillis === 'function') {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value?.toDate === 'function') {
    const date = value.toDate();
    const ms = date instanceof Date ? date.getTime() : NaN;
    return Number.isFinite(ms) ? ms : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function isPostExpired(post, now = Date.now()) {
  const raw = post?.expiresAt ?? post?.lifecycleSettings?.expiresAt;
  const expiresAt = toExpiryMillis(raw);
  return expiresAt !== null && expiresAt <= now;
}

export function filterExpiredPosts(posts, now = Date.now()) {
  return Array.isArray(posts) ? posts.filter((post) => post && !isPostExpired(post, now)) : [];
}
