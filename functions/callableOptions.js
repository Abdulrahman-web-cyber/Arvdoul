// functions/callableOptions.js
//
// Shared runtime options builder for Firebase Cloud Functions callables.
// Keeps App Check enforcement toggleable via environment config without
// duplicating boilerplate across 100+ endpoints.

const ENFORCE_APP_CHECK = String(process.env.ENFORCE_APPCHECK || '').trim().toLowerCase() === 'true';

/**
 * Returns runtime options passed to `functions.https.onCall(callableOptions(), handler)`
 * (or v1 runtime config overrides where applicable).
 * @param {Record<string, any>} [overrides]
 */
function callableOptions(overrides = {}) {
  return {
    ...(ENFORCE_APP_CHECK ? { enforceAppCheck: true } : {}),
    ...(overrides && typeof overrides === 'object' ? overrides : {}),
  };
}

module.exports = {
  callableOptions,
  ENFORCE_APP_CHECK,
};
