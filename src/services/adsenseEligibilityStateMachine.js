// src/services/adsenseEligibilityStateMachine.js
//
// Fail-closed 12-state AdSense Publisher & Site Lifecycle State Machine.
// Explicitly separates verification readiness from live ad-request authorization
// and never trusts client localStorage toggles to elevate publisher status.

export const ADSENSE_SITE_STATES = Object.freeze({
  UNVERIFIED: 'UNVERIFIED',
  ACCOUNT_INCOMPLETE: 'ACCOUNT_INCOMPLETE',
  SITE_NOT_ADDED: 'SITE_NOT_ADDED',
  SITE_VERIFICATION_PENDING: 'SITE_VERIFICATION_PENDING',
  UNDER_REVIEW: 'UNDER_REVIEW',
  REQUIRES_ATTENTION: 'REQUIRES_ATTENTION',
  REJECTED: 'REJECTED',
  APPROVED: 'APPROVED',
  SUSPENDED: 'SUSPENDED',
  SERVING_LIMITED: 'SERVING_LIMITED',
  ACCOUNT_RESTRICTED: 'ACCOUNT_RESTRICTED',
  ACTIVE: 'ACTIVE',
});

const KNOWN_STATES = new Set(Object.values(ADSENSE_SITE_STATES));

const HARD_BLOCKED_STATES = new Set([
  ADSENSE_SITE_STATES.REJECTED,
  ADSENSE_SITE_STATES.SUSPENDED,
  ADSENSE_SITE_STATES.ACCOUNT_RESTRICTED,
  ADSENSE_SITE_STATES.REQUIRES_ATTENTION,
  ADSENSE_SITE_STATES.ACCOUNT_INCOMPLETE,
  ADSENSE_SITE_STATES.SITE_NOT_ADDED,
]);

const VERIFICATION_SCRIPT_STATES = new Set([
  ADSENSE_SITE_STATES.SITE_VERIFICATION_PENDING,
  ADSENSE_SITE_STATES.UNDER_REVIEW,
  ADSENSE_SITE_STATES.APPROVED,
  ADSENSE_SITE_STATES.ACTIVE,
]);

export function normalizeAdSenseState(rawStatus) {
  const normalized = String(rawStatus || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return KNOWN_STATES.has(normalized) ? normalized : ADSENSE_SITE_STATES.UNVERIFIED;
}

/**
 * Resolves the authoritative runtime AdSense state.
 * Fails closed unless every prerequisite holds.
 */
export function resolveAdSenseState({
  siteStatus = ADSENSE_SITE_STATES.UNVERIFIED,
  accountVerified = false,
  hostVerified = false,
  paymentBlocking = false,
  pinBlocking = false,
  featureFlagEnabled = false,
  verificationEnabled = false,
  // Explicitly ignored — client-side storage may NEVER promote publisher status
  localStorageVerifiedHint: _ignoredHint = false,
} = {}) {
  let state = normalizeAdSenseState(siteStatus);

  if (HARD_BLOCKED_STATES.has(state)) {
    return {
      state,
      allowLiveAdRequests: false,
      allowVerificationScript: false,
      reason: `ADSENSE_STATE_${state}`,
    };
  }

  if (state === ADSENSE_SITE_STATES.SERVING_LIMITED) {
    return {
      state,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'ADSENSE_SERVING_LIMITED_SUPPRESSED',
    };
  }

  if (state === ADSENSE_SITE_STATES.ACTIVE) {
    if (!accountVerified) {
      return {
        state: ADSENSE_SITE_STATES.ACCOUNT_INCOMPLETE,
        allowLiveAdRequests: false,
        allowVerificationScript: false,
        reason: 'ACCOUNT_VERIFICATION_REQUIRED',
      };
    }
    if (!hostVerified) {
      return {
        state: verificationEnabled
          ? ADSENSE_SITE_STATES.SITE_VERIFICATION_PENDING
          : ADSENSE_SITE_STATES.SITE_NOT_ADDED,
        allowLiveAdRequests: false,
        allowVerificationScript: Boolean(verificationEnabled),
        reason: 'HOST_VERIFICATION_REQUIRED',
      };
    }
    if (paymentBlocking || pinBlocking) {
      return {
        state: ADSENSE_SITE_STATES.ACCOUNT_INCOMPLETE,
        allowLiveAdRequests: false,
        allowVerificationScript: false,
        reason: paymentBlocking ? 'PAYMENT_PROFILE_INCOMPLETE' : 'PIN_VERIFICATION_REQUIRED',
      };
    }
    if (!featureFlagEnabled) {
      return {
        state: ADSENSE_SITE_STATES.APPROVED,
        allowLiveAdRequests: false,
        allowVerificationScript: Boolean(verificationEnabled),
        reason: 'ADSENSE_WEB_FLAG_DISABLED',
      };
    }
    return {
      state: ADSENSE_SITE_STATES.ACTIVE,
      allowLiveAdRequests: true,
      allowVerificationScript: true,
      reason: 'ADSENSE_ACTIVE',
    };
  }

  if (state === ADSENSE_SITE_STATES.APPROVED) {
    if (!accountVerified || !hostVerified || paymentBlocking || pinBlocking) {
      return {
        state: !accountVerified ? ADSENSE_SITE_STATES.ACCOUNT_INCOMPLETE : ADSENSE_SITE_STATES.REQUIRES_ATTENTION,
        allowLiveAdRequests: false,
        allowVerificationScript: false,
        reason: 'APPROVED_PREREQUISITES_UNMET',
      };
    }
    if (featureFlagEnabled) {
      return {
        state: ADSENSE_SITE_STATES.ACTIVE,
        allowLiveAdRequests: true,
        allowVerificationScript: true,
        reason: 'ADSENSE_ACTIVE',
      };
    }
    return {
      state: ADSENSE_SITE_STATES.APPROVED,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'ADSENSE_WEB_FLAG_DISABLED',
    };
  }

  const allowVerificationScript = Boolean(
    verificationEnabled &&
      hostVerified &&
      VERIFICATION_SCRIPT_STATES.has(state)
  );

  return {
    state,
    allowLiveAdRequests: false,
    allowVerificationScript,
    reason: `ADSENSE_STATE_${state}`,
  };
}
