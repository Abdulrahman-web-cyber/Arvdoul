// src/services/adsenseEligibilityEngine.js
//
// Centralized fail-closed AdSense serving & verification decision engine.
// Combines feature flags, config validation, host/PWA/offline runtime checks,
// 12-state publisher governance, consent gating, and brand-safety adjacency.

import {
  isValidAdSenseClientId,
  isValidAdSenseSlotId,
  readAdSenseGovernanceConfig,
} from '../config/adsenseConfig.js';
import {
  isAdSenseRouteExcluded,
  resolveAdSensePlacement,
} from '../config/adPlacementRegistry.js';
import {
  ADSENSE_SITE_STATES,
  resolveAdSenseState,
} from './adsenseEligibilityStateMachine.js';
import { consentService } from './consentService.js';
import { evaluateAdSafety } from './adSafetyService.js';
import { featureFlagService } from './featureFlagService.js';
import { getAdNetworkConfig } from './adMobService.js';

export const AD_SLOT_STATES = Object.freeze({
  DISABLED: 'DISABLED',
  ELIGIBLE: 'ELIGIBLE',
  RESERVED: 'RESERVED',
  SDK_READY: 'SDK_READY',
  REQUESTED: 'REQUESTED',
  FILLED: 'FILLED',
  UNFILLED: 'UNFILLED',
  FAILED: 'FAILED',
  SUPPRESSED: 'SUPPRESSED',
  CONSENT_BLOCKED: 'CONSENT_BLOCKED',
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',
  POLICY_BLOCKED: 'POLICY_BLOCKED',
  ROUTE_INELIGIBLE: 'ROUTE_INELIGIBLE',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
});

export function evaluateAdSenseEligibility({
  placement = 'home',
  pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '',
  featureFlagEnabled,
  adNetworkConfig,
  adUnitSlotId,
  consentDecision,
  safetyContext = {},
  isAdHidden = false,
  governanceOverrides = {},
  accountVerified = false,
  paymentBlocking = false,
  pinBlocking = false,
} = {}) {
  if (isAdHidden) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.SUPPRESSED,
      siteState: ADSENSE_SITE_STATES.UNVERIFIED,
      reason: 'VIEWER_HIDDEN',
    };
  }

  const netCfg = adNetworkConfig || getAdNetworkConfig();
  const govCfg = readAdSenseGovernanceConfig({
    clientId: netCfg.adSenseClientId || undefined,
    ...governanceOverrides,
  });

  if (govCfg.nativeCapacitor || govCfg.standalonePwa) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.NOT_SUPPORTED,
      siteState: govCfg.siteStatus,
      reason: govCfg.nativeCapacitor ? 'NATIVE_CAPACITOR_USE_ADMOB' : 'PWA_STANDALONE_SUPPRESSED',
    };
  }

  if (govCfg.offline) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.SUPPRESSED,
      siteState: govCfg.siteStatus,
      reason: 'OFFLINE_SUPPRESSED',
    };
  }

  if (isAdSenseRouteExcluded(pathname)) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.ROUTE_INELIGIBLE,
      siteState: govCfg.siteStatus,
      reason: 'EXCLUDED_ROUTE',
    };
  }

  const placementSpec = resolveAdSensePlacement(placement, netCfg);
  if (!placementSpec) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.ROUTE_INELIGIBLE,
      siteState: govCfg.siteStatus,
      reason: 'INELIGIBLE_PLACEMENT',
    };
  }

  const flagOn =
    featureFlagEnabled !== undefined
      ? Boolean(featureFlagEnabled)
      : featureFlagService.isEnabled('ads.adsense_web');

  const resolvedClientId = String(govCfg.clientId || '').trim();
  const resolvedSlotId = String(adUnitSlotId || placementSpec.slotId || '').trim();

  if (!isValidAdSenseClientId(resolvedClientId) || !govCfg.idsMatch) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.CONFIGURATION_ERROR,
      siteState: govCfg.siteStatus,
      reason: 'INVALID_OR_MISMATCHED_CLIENT_ID',
    };
  }

  if (!govCfg.hostAllowed) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.CONFIGURATION_ERROR,
      siteState: govCfg.siteStatus,
      reason: 'DISALLOWED_HOST',
    };
  }

  const stateEval = resolveAdSenseState({
    siteStatus: govCfg.siteStatus,
    accountVerified: accountVerified || netCfg.adSenseAccountVerified === true,
    hostVerified: govCfg.hostAllowed,
    paymentBlocking,
    pinBlocking,
    featureFlagEnabled: flagOn,
    verificationEnabled: govCfg.verificationEnabled,
  });

  if (!flagOn) {
    return {
      eligible: false,
      allowVerificationMeta: stateEval.allowVerificationScript,
      lifecycleState: AD_SLOT_STATES.DISABLED,
      siteState: stateEval.state,
      clientId: resolvedClientId,
      reason: 'ADSENSE_WEB_FLAG_DISABLED',
    };
  }

  if (!stateEval.allowLiveAdRequests) {
    return {
      eligible: false,
      allowVerificationMeta: stateEval.allowVerificationScript,
      lifecycleState: AD_SLOT_STATES.DISABLED,
      siteState: stateEval.state,
      clientId: resolvedClientId,
      reason: stateEval.reason,
    };
  }

  if (!isValidAdSenseSlotId(resolvedSlotId)) {
    return {
      eligible: false,
      allowVerificationMeta: stateEval.allowVerificationScript,
      lifecycleState: AD_SLOT_STATES.CONFIGURATION_ERROR,
      siteState: stateEval.state,
      clientId: resolvedClientId,
      reason: 'INVALID_OR_MISSING_SLOT_ID',
    };
  }

  const consent = consentDecision || consentService.getDecision();
  if (!consent?.canRequestAds) {
    return {
      eligible: false,
      allowVerificationMeta: stateEval.allowVerificationScript,
      lifecycleState: AD_SLOT_STATES.CONSENT_BLOCKED,
      siteState: stateEval.state,
      clientId: resolvedClientId,
      slotId: resolvedSlotId,
      reason: consent?.reason || 'CONSENT_REQUIRED',
    };
  }

  const safety = evaluateAdSafety({
    placement: placementSpec.id,
    ...safetyContext,
  });
  if (!safety.safe) {
    return {
      eligible: false,
      allowVerificationMeta: false,
      lifecycleState: AD_SLOT_STATES.POLICY_BLOCKED,
      siteState: stateEval.state,
      clientId: resolvedClientId,
      slotId: resolvedSlotId,
      reason: safety.code,
    };
  }

  return {
    eligible: true,
    allowVerificationMeta: stateEval.allowVerificationScript,
    lifecycleState: AD_SLOT_STATES.ELIGIBLE,
    siteState: stateEval.state,
    reason: 'ELIGIBLE',
    network: 'adsense',
    placement: placementSpec.id,
    clientId: resolvedClientId,
    slotId: resolvedSlotId,
    adFormat: placementSpec.adFormat,
    minHeight: placementSpec.minHeight,
    requestNonPersonalizedAds: consent.requestNonPersonalizedAds,
    personalized: Boolean(consent.personalized),
  };
}
