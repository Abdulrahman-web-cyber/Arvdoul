// src/services/adsenseEligibilityStateMachine.js
//
// Deterministic 12-state lifecycle machine governing Google AdSense ownership
// verification, review status, billing/PIN holds, and live serving eligibility.

export const ADSENSE_SITE_STATES = Object.freeze({
  UNVERIFIED: 'UNVERIFIED',
  UNVERIFIED_HOST: 'UNVERIFIED_HOST',
  VERIFICATION_ONLY: 'VERIFICATION_ONLY',
  REVIEW_PENDING: 'REVIEW_PENDING',
  APPROVED: 'APPROVED',
  ACTIVE: 'ACTIVE',
  ADS_TXT_MISSING: 'ADS_TXT_MISSING',
  PAYMENT_HOLD: 'PAYMENT_HOLD',
  PIN_HOLD: 'PIN_HOLD',
  NEEDS_ATTENTION: 'NEEDS_ATTENTION',
  SUSPENDED: 'SUSPENDED',
  DISABLED: 'DISABLED',
});

// Preserve backward-compatible alias used across adMobService
export const ADSENSE_STATES = ADSENSE_SITE_STATES;

export function resolveAdSenseState({
  siteStatus = '',
  accountVerified = false,
  hostVerified = false,
  featureFlagEnabled = false,
  verificationEnabled = false,
  paymentBlocking = false,
  pinBlocking = false,
} = {}) {
  // Never trust client-side localStorage escalation hints
  if (!hostVerified) {
    return {
      state: ADSENSE_SITE_STATES.UNVERIFIED_HOST,
      allowLiveAdRequests: false,
      allowVerificationScript: false,
      reason: 'Current hostname is not in the AdSense production allowlist.',
    };
  }

  if (paymentBlocking) {
    return {
      state: ADSENSE_SITE_STATES.PAYMENT_HOLD,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'AdSense payment hold blocks live ad serving.',
    };
  }

  if (pinBlocking) {
    return {
      state: ADSENSE_SITE_STATES.PIN_HOLD,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'AdSense address/PIN verification hold blocks live ad serving.',
    };
  }

  const rawStatus = String(siteStatus || '').trim().toUpperCase();

  if (rawStatus === 'SUSPENDED' || rawStatus === 'REJECTED' || rawStatus === 'POLICY_DISABLED') {
    return {
      state: ADSENSE_SITE_STATES.SUSPENDED,
      allowLiveAdRequests: false,
      allowVerificationScript: false,
      reason: `AdSense site status is ${rawStatus}.`,
    };
  }

  if (rawStatus === 'ADS_TXT_MISSING') {
    return {
      state: ADSENSE_SITE_STATES.ADS_TXT_MISSING,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'Authorized seller ads.txt verification is missing.',
    };
  }

  if (rawStatus === 'NEEDS_ATTENTION') {
    return {
      state: ADSENSE_SITE_STATES.NEEDS_ATTENTION,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'Site requires policy or review attention before serving ads.',
    };
  }

  if (rawStatus === 'PAYMENT_HOLD') {
    return {
      state: ADSENSE_SITE_STATES.PAYMENT_HOLD,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'AdSense payment hold blocks live ad serving.',
    };
  }

  if (rawStatus === 'PIN_HOLD') {
    return {
      state: ADSENSE_SITE_STATES.PIN_HOLD,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'AdSense PIN hold blocks live ad serving.',
    };
  }

  const isStatusLive = rawStatus === 'ACTIVE' || rawStatus === 'APPROVED' || rawStatus === 'READY';
  const resolvedLiveState = rawStatus === 'APPROVED' ? ADSENSE_SITE_STATES.APPROVED : ADSENSE_SITE_STATES.ACTIVE;

  if ((isStatusLive || (accountVerified && !rawStatus)) && accountVerified === true && featureFlagEnabled === true) {
    return {
      state: resolvedLiveState,
      allowLiveAdRequests: true,
      allowVerificationScript: Boolean(verificationEnabled || true),
      reason: 'Site approved and live AdSense feature flag enabled.',
    };
  }

  if (rawStatus === 'GETTING_READY' || rawStatus === 'PENDING' || rawStatus === 'NEEDS_REVIEW' || rawStatus === 'REVIEW_PENDING') {
    return {
      state: ADSENSE_SITE_STATES.REVIEW_PENDING,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'Verification tag active while awaiting Google AdSense approval.',
    };
  }

  if (verificationEnabled || rawStatus === 'VERIFICATION_ONLY') {
    return {
      state: ADSENSE_SITE_STATES.VERIFICATION_ONLY,
      allowLiveAdRequests: false,
      allowVerificationScript: Boolean(verificationEnabled),
      reason: 'Ownership verification active without live ad serving.',
    };
  }

  return {
    state: rawStatus === 'UNVERIFIED' ? ADSENSE_SITE_STATES.UNVERIFIED : ADSENSE_SITE_STATES.DISABLED,
    allowLiveAdRequests: false,
    allowVerificationScript: false,
    reason: !accountVerified
      ? 'AdSense account verification is incomplete.'
      : featureFlagEnabled
        ? 'Site status is not approved for live ads.'
        : 'AdSense web flag disabled.',
  };
}

export default resolveAdSenseState;
