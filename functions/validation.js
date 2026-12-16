// functions/validation.js — bounds for callable payloads.
//
// Callables bypass Firestore rules: `sendGift`, `publishVibe`, `createCommunity`
// and friends write documents with the Admin SDK, so a `firestore.rules` size
// bound does not apply to them. A modified client could therefore store a 10 MB
// caption through a callable while the same write is rejected through the SDK.
// These helpers are the server-side equivalent of the rules bounds.

const LIMITS = Object.freeze({
  displayName: 80,
  messageText: 4000,
  caption: 2200,
  title: 200,
  description: 5000,
  reason: 1000,
  url: 2000,
  handle: 40,
  email: 254,
  shortText: 120,
});

/** @param {unknown} value */
function asString(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * Validate an optional/required string field.
 *
 * @param {unknown} value
 * @param {object} opts
 * @param {string} opts.field  field name used in the error message
 * @param {number} [opts.max]
 * @param {number} [opts.min]
 * @param {boolean} [opts.required]
 * @returns {string} the trimmed value ('' when absent and optional)
 * @throws {Error} with `code: 'invalid-argument'` when the bound is violated
 */
function assertString(value, { field, max = LIMITS.description, min = 0, required = false } = {}) {
  const raw = asString(value);
  const trimmed = raw.trim();
  if (!trimmed) {
    if (required) {
      const err = new Error(`${field} is required`);
      err.code = 'invalid-argument';
      throw err;
    }
    return '';
  }
  if (trimmed.length < min) {
    const err = new Error(`${field} must be at least ${min} characters`);
    err.code = 'invalid-argument';
    throw err;
  }
  if (trimmed.length > max) {
    const err = new Error(`${field} must be at most ${max} characters`);
    err.code = 'invalid-argument';
    throw err;
  }
  return trimmed;
}

/**
 * @param {unknown} value
 * @param {object} opts
 * @returns {number}
 */
function assertNumber(value, { field, min = -Infinity, max = Infinity, integer = false, fallback = null } = {}) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== null) return fallback;
    const err = new Error(`${field} is required`);
    err.code = 'invalid-argument';
    throw err;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    const err = new Error(`${field} must be a number`);
    err.code = 'invalid-argument';
    throw err;
  }
  if (integer && !Number.isInteger(num)) {
    const err = new Error(`${field} must be an integer`);
    err.code = 'invalid-argument';
    throw err;
  }
  if (num < min || num > max) {
    const err = new Error(`${field} must be between ${min} and ${max}`);
    err.code = 'invalid-argument';
    throw err;
  }
  return num;
}

/**
 * Bound an array's length and (optionally) every element's string length.
 *
 * @param {unknown} value
 * @param {object} opts
 * @returns {Array}
 */
function assertArray(value, { field, max = 50, elementMax = null, min = 0 } = {}) {
  const arr = Array.isArray(value) ? value : [];
  if (arr.length < min) {
    const err = new Error(`${field} needs at least ${min} item(s)`);
    err.code = 'invalid-argument';
    throw err;
  }
  if (arr.length > max) {
    const err = new Error(`${field} must have at most ${max} items`);
    err.code = 'invalid-argument';
    throw err;
  }
  if (elementMax !== null) {
    for (const item of arr) {
      if (typeof item === 'string' && item.length > elementMax) {
        const err = new Error(`each ${field} item must be at most ${elementMax} characters`);
        err.code = 'invalid-argument';
        throw err;
      }
    }
  }
  return arr;
}

/** Reject a `blob:`/`data:`/`javascript:` media URL — only durable https links. */
function assertHttpsUrl(value, { field, required = false } = {}) {
  const str = assertString(value, { field, max: LIMITS.url, required });
  if (!str) return '';
  if (!/^https:\/\//i.test(str)) {
    const err = new Error(`${field} must be an https URL`);
    err.code = 'invalid-argument';
    throw err;
  }
  return str;
}

/**
 * Truncate a free-text payload field to a bound. Kept as the drop-in shape the
 * existing callables use (`cleanText(payload.name, 80)`) so the bound lives in
 * one module instead of one copy per file.
 */
function cleanText(value, max = LIMITS.description) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

module.exports = {
  LIMITS,
  cleanText,
  assertString,
  assertNumber,
  assertArray,
  assertHttpsUrl,
};
