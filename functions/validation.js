// functions/validation.js
//
// Canonical server-side text sanitization and payload bounding helpers shared
// across Cloud Function modules (communities, collaboration, moderation).

/**
 * Strip ASCII control characters (preserving tabs/newlines unless disallowed),
 * trim whitespace, and enforce a strict maximum character length.
 *
 * @param {unknown} value
 * @param {number} [maxLen=1000]
 * @returns {string}
 */
function cleanText(value, maxLen = 1000) {
  if (value === null || value === undefined) return '';
  const limit = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0 ? Math.floor(Number(maxLen)) : 1000;
  let normalized = String(value);
  // Strip NUL and C0 control characters except \n (10) and \t (9)
  let sanitized = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if (code === 10 || code === 9 || (code >= 32 && code !== 127)) {
      sanitized += normalized[i];
    }
  }
  return sanitized.trim().slice(0, limit);
}

/**
 * Normalize an integer within [min, max], returning `fallback` when invalid.
 */
function cleanInt(value, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.trunc(n);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

module.exports = {
  cleanText,
  cleanInt,
};
