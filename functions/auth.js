// functions/auth.js — the single definition of "who is calling, and are they
// an admin" for every Cloud Function module.
//
// Before this module existed there were four competing answers:
//   * `getUserIdFromContext` was copy-pasted into user.js and monetization.js
//   * `isAdmin` read `admins/{uid}` in index.js, moderation.js and admin.js
//   * user.js and notifications.js trusted a `token.admin` custom claim that
//     nothing in the codebase ever sets
// A caller could therefore be an admin for one endpoint and not another. The
// `admins/{uid}` document is the canonical grant (it is also what
// firestore.rules checks). A cached custom claim is not trusted: revoking the
// document must take effect without waiting for token expiry.

const admin = require('firebase-admin');
const functions = require('firebase-functions');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

/**
 * An email/password signup receives a usable ID token before the address is
 * verified. Firestore rules already reject that session, but callables run with
 * the Admin SDK and bypass rules, so every callable must check the same claim.
 * Phone sign-in proves possession with `phone_number`; Google/Apple carry
 * `email_verified`; `custom` is the emulator/Admin SDK test provider.
 */
const isVerifiedAuthContext = (context) => {
  const token = context?.auth?.token || {};
  return token.email_verified === true ||
    token.email_verified === 'true' ||
    token.phone_number != null ||
    ['google.com', 'apple.com', 'phone', 'custom'].includes(token.firebase?.sign_in_provider);
};

const assertVerifiedSession = (context) => {
  if (!isVerifiedAuthContext(context)) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Verify your email address before continuing.'
    );
  }
};

/**
 * Returns the caller's uid, or throws `unauthenticated`. Verified-session
 * enforcement is on by default; only account deletion opts out so an
 * unverified account can still remove itself.
 */
const getUserIdFromContext = (context, options = {}) => {
  if (!context || !context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError('unauthenticated', 'You must be logged in.');
  }
  if (options.allowUnverified !== true) {
    assertVerifiedSession(context);
  }
  return context.auth.uid;
};

/**
 * True when `uid` holds an admin grant, via the `admins/{uid}` document or an
 * `admin: true` custom claim. Failures to read the document are treated as
 * "not an admin" so a Firestore hiccup can never widen access.
 */
const isAdmin = async (uid) => {
  if (!uid) return false;
  try {
    const snap = await db.doc(`admins/${uid}`).get();
    if (snap.exists) return true;
  } catch (err) {
    // Fail closed: never grant on an unreadable document. Log so an admin
    // locked out by a transient read error is diagnosable instead of silent.
    functions.logger.warn('Admin grant lookup failed; treating as non-admin', { uid, error: err.message });
  }
  return false;
};

/**
 * Combined check used by every admin-gated callable. Accepts either a uid or a
 * context. A custom claim is a cached snapshot of a grant that can be revoked
 * in `admins/{uid}`; trusting it would keep a revoked admin authorised until
 * the token expires, so the doc is the only source of truth.
 */
async function checkIsAdmin(uidOrContext) {
  if (typeof uidOrContext === 'string') return isAdmin(uidOrContext);
  const context = uidOrContext;
  const uid = context?.auth?.uid;
  if (!uid) return false;
  return isAdmin(uid);
}

/** Throws `unauthenticated` / `permission-denied` and returns the admin uid. */
async function assertAdmin(context) {
  const uid = getUserIdFromContext(context);
  if (!(await checkIsAdmin(context))) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
  return uid;
}

const FINANCIAL_ROLES = Object.freeze([
  'finance_viewer',
  'payout_reviewer',
  'refund_operator',
  'fraud_investigator',
  'financial_admin',
  'super_admin',
]);

/**
 * Resolve effective admin roles for `uid` (or auth context).
 * Backward compatibility: a legacy `admins/{uid}` document that has no
 * explicit `roles` array defaults to `['super_admin']` so existing admins keep
 * full operational access without requiring a database backfill.
 */
async function resolveAdminRoles(uidOrContext) {
  const uid = typeof uidOrContext === 'string'
    ? uidOrContext
    : uidOrContext?.auth?.uid;
  if (!uid) return [];
  try {
    const snap = await db.doc(`admins/${uid}`).get();
    if (!snap.exists) return [];
    const rawRoles = snap.data()?.roles;
    if (Array.isArray(rawRoles) && rawRoles.length > 0) {
      const normalized = rawRoles
        .map((r) => String(r || '').trim().toLowerCase())
        .filter(Boolean);
      return normalized.length > 0 ? Array.from(new Set(normalized)) : ['super_admin'];
    }
    return ['super_admin'];
  } catch (err) {
    functions.logger.warn('Admin role lookup failed; treating as unprivileged', { uid, error: err.message });
    return [];
  }
}

/**
 * Require both admin membership (`admins/{uid}`) and at least one role from
 * `allowedRoles` (with `super_admin` always authorized).
 */
async function assertAdminRole(context, allowedRoles = FINANCIAL_ROLES) {
  const uid = getUserIdFromContext(context);
  const roles = await resolveAdminRoles(uid);
  if (!roles.length) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required.');
  }
  const normalizedAllowed = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  const hasAccess = roles.includes('super_admin')
    || normalizedAllowed.some((role) => roles.includes(String(role || '').toLowerCase()));
  if (!hasAccess) {
    throw new functions.https.HttpsError(
      'permission-denied',
      `Financial role permission denied. Required one of: ${normalizedAllowed.join(', ')}.`
    );
  }
  return { uid, roles };
}

/**
 * Email for server-side flows that need it (Stripe onboarding, notifications).
 * PII lives on users_private/{uid}; the public users/{uid} doc is only read as a
 * fallback for accounts created before the split. Callers must already be
 * authorised for the uid they pass in.
 */
async function getUserEmail(uid) {
  if (!uid) return undefined;
  try {
    const snap = await db.doc(`users_private/${uid}`).get();
    if (snap.exists && snap.data()?.email) return snap.data().email;
  } catch (err) {
    functions.logger.warn('users_private email read failed; trying legacy users doc', { uid, error: err.message });
  }
  try {
    const snap = await db.doc(`users/${uid}`).get();
    return snap.exists ? snap.data()?.email || undefined : undefined;
  } catch (err) {
    functions.logger.warn('legacy users email read failed; returning no email', { uid, error: err.message });
    return undefined;
  }
}

/**
 * Read runtime configuration safely: checks process.env[envKey] first, then falls
 * back to legacy functions.config() without crashing on firebase-functions v7.
 */
function getRuntimeConfig(envKey, cfgPath, fallback = undefined) {
  if (envKey && process.env[envKey] !== undefined && process.env[envKey] !== '') {
    return process.env[envKey];
  }
  if (cfgPath) {
    try {
      const cfg = typeof functions.config === 'function' ? functions.config() : null;
      const val = String(cfgPath)
        .split('.')
        .reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), cfg);
      if (val !== undefined && val !== '') return val;
    } catch {
      // functions.config() throws on v7 / isolated runtimes when unconfigured
    }
  }
  return fallback;
}

module.exports = {
  FINANCIAL_ROLES,
  isVerifiedAuthContext,
  assertVerifiedSession,
  getUserIdFromContext,
  isAdmin,
  checkIsAdmin,
  assertAdmin,
  resolveAdminRoles,
  assertAdminRole,
  getUserEmail,
  getRuntimeConfig,
};
