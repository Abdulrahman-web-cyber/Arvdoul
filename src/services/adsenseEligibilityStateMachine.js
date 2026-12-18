// src/services/adsenseEligibilityStateMachine.js
//
// Deterministic lifecycle state machine separating:
//   - Google Search/AdSense ownership verification (`VERIFICATION_ONLY`)
//   - Site approval review (`REVIEW_PENDING`)
//   - Approved live serving (`READY_LIVE`)
//   - Disabled / unverified hosts

export const ADSENSE_STATES = Object.freeze({
  DISABLED: 'DISABLED',
  UNVERIFIED_HOST: 'UNVERIFIED_HOST',
  VERIFICATION_ONLY: 'VERIFICATION_ONLY',
  REVIEW_PENDING: 'REVIEW_PENDING',
  SUSPENDED: 'SUSPENDED',
  READY_LIVE: 'READY_LIVE',
});

export function resolveAdSenseState({
  siteStatus = '',
  accountVerified = false,
  hostVerified = false,
  featureFlagEnabled = false,
  verificationEnabled = false,
} = {}) {
  if (!hostVerified) {
    return {
      state: ADSENSE_STATES.UNVERIFIED_HOST,
      allowLiveAdRequests: false,
      allowVerificationScript: false,
      reason: 'Current hostname is not in the AdSense allowlist.',
    };
  }

  const status = String(siteStatus || '').trim().toLowerCase();

  if (status === 'suspended' || status === 'rejected' || status === 'policy_disabled') {
    return {
      state: ADSENSE_STATES.SUSPENDED,
      allowLiveAdRequests: false,
      allowVerificationScript: false,
      reason: `AdSense site status is ${status}.`,
    };
  }

  const isSiteApproved = status === 'ready' || status === 'approved' || accountVerified === true;

  if (isSiteApproved && featureFlagEnabled === true) {
    return {
      state: ADSENSE_STATES.READY_LIVE,
      allowLiveAdRequests: true,
      allowVerificationScript: Boolean(verificationEnabled || true),
      reason: 'Site approved and live AdSense feature flag enabled.',
    };
  }

  if (verificationEnabled) {
    return {
      state: status === 'getting_ready' || status === 'pending' || status === 'needs_review'
        ? ADSENSE_STATES.REVIEW_PENDING
        : ADSENSE_STATES.VERIFICATION_ONLY,
      allowLiveAdRequests: false,
      allowVerificationScript: true,
      reason: isSiteApproved
        ? 'Site verified; awaiting live ad feature flag.'
        : 'Verification tag active while awaiting Google AdSense approval.',
    };
  }

  return {
    state: status === 'getting_ready' || status === 'pending'
      ? ADSENSE_STATES.REVIEW_PENDING
      : ADSENSE_STATES.DISABLED,
    allowLiveAdRequests: false,
    allowVerificationScript: false,
    reason: featureFlagEnabled
      ? 'Site approval pending (VITE_ADSENSE_SITE_STATUS is not ready).'
      : 'AdSense web flag disabled.',
  };
}

export default resolveAdSenseState;
