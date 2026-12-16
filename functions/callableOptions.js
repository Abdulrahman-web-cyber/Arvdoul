// functions/callableOptions.js — shared options for every callable.
//
// App Check is initialized on the client (`src/firebase/firebase.js`) but was
// never enforced server-side, so a script holding a valid ID token could call
// any of the ~240 callables — the reCAPTCHA attestation was decorative. The
// switch stays OFF by default so an environment without a site key keeps
// working, and flips every callable that opts in with one deploy variable:
//
//   ENFORCE_APP_CHECK=true firebase deploy --only functions
//
// Opt in with `functions.https.onCall(callableOptions(), handler)`. Money and
// admin handlers must opt in (pinned by `callableAppCheckGuard.test.js`).

const ENFORCE_APP_CHECK = process.env.ENFORCE_APP_CHECK === 'true';

/**
 * @param {object} [extra] extra callable options (region, memory, timeout…)
 * @returns {object}
 */
function callableOptions(extra = {}) {
  return { enforceAppCheck: ENFORCE_APP_CHECK, ...extra };
}

module.exports = { callableOptions, ENFORCE_APP_CHECK };
