// src/services/adsenseEligibilityEngine.js
//
// Evaluates whether a given route, placement, consent state, governance state,
// and surrounding content context may legally and safely render a Google AdSense slot.

import { readAdSenseGovernanceConfig } from '../config/adsenseConfig.js';
import { isAdSenseRouteExcluded, resolveAdSensePlacement } from '../config/adPlacementRegistry.js';
import { resolveAdSenseState } from './adsenseEligibilityStateMachine.js';
import { evaluateAdSafety } from './adSafetyService.js';
import { consentService } from './consentService.js';

export const AD_SLOT_STATES = Object.freeze({
  DISABLED: 'DISABLED',
  ROUTE_EXCLUDED: 'ROUTE_EXCLUDED',
  UNSAFE_CONTEXT: 'UNSAFE_CONTEXT',
  CONSENT_REQUIRED: 'CONSENT_REQUIRED',
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  UNCONFIGURED: 'UNCONFIGURED',
  ID_MISMATCH: 'ID_MISMATCH',
  HOST_UNVERIFIED: 'HOST_UNVERIFIED',
  ACCOUNT_UNVERIFIED: 'ACCOUNT_UNVERIFIED',
  REVIEW_PENDING: 'REVIEW_PENDING',
  SUSPENDED: 'SUSPENDED',
  LOADING: 'LOADING',
  UNFILLED: 'UNFILLED',
  ELIGIBLE: 'ELIGIBLE',
});

export function isExcludedAdSenseRoute(pathname = '') {
  return isAdSenseRouteExcluded(pathname);
}

export function evaluateAdSenseEligibility({
  placement = 'home',
  pathname = '/',
  featureFlagEnabled = false,
  adNetworkConfig = null,
  adUnitSlotId = '',
  consentDecision = null,
  safetyContext = {},
  accountVerified,
  governanceOverrides = null,
} = {}) {
  const effectiveConsent = consentDecision || consentService.getDecision();
  const requestNpa = effectiveConsent?.requestNonPersonalizedAds ? 1 : 0;

  if (!featureFlagEnabled) {
    return {
      eligible: false,
      reason: 'feature_flag_disabled',
      lifecycleState: AD_SLOT_STATES.DISABLED,
      state: AD_SLOT_STATES.DISABLED,
      clientId: '',
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  if (isAdSenseRouteExcluded(pathname)) {
    return {
      eligible: false,
      reason: 'route_excluded',
      lifecycleState: AD_SLOT_STATES.ROUTE_EXCLUDED,
      state: AD_SLOT_STATES.ROUTE_EXCLUDED,
      clientId: '',
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  const netCfg = adNetworkConfig || {};
  const gov = readAdSenseGovernanceConfig({
    clientId: governanceOverrides?.clientId ?? (netCfg.adSenseClientId || undefined),
    publisherId: governanceOverrides?.publisherId ?? (netCfg.adSensePublisherId || undefined),
    siteStatus: governanceOverrides?.siteStatus ?? (netCfg.adSenseSiteStatus || undefined),
    verificationEnabled: governanceOverrides?.verificationEnabled ?? (netCfg.adSenseVerificationEnabled || undefined),
    hostname: governanceOverrides?.hostname,
    standalonePwa: governanceOverrides?.standalonePwa,
    offline: governanceOverrides?.offline,
  });

  const isCapacitorNative =
    governanceOverrides?.nativeCapacitor === true ||
    (typeof window !== 'undefined' && Boolean(window.Capacitor?.isNativePlatform?.()));

  if (gov.standalonePwa || gov.offline || isCapacitorNative) {
    return {
      eligible: false,
      reason: gov.standalonePwa ? 'standalone_pwa_suppressed' : isCapacitorNative ? 'native_runtime' : 'offline',
      lifecycleState: AD_SLOT_STATES.NOT_SUPPORTED,
      state: AD_SLOT_STATES.NOT_SUPPORTED,
      clientId: gov.clientId,
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  const safety = evaluateAdSafety({
    placement,
    ...safetyContext,
  });
  if (!safety.safe) {
    return {
      eligible: false,
      reason: `unsafe_context:${safety.reason}`,
      lifecycleState: AD_SLOT_STATES.UNSAFE_CONTEXT,
      state: AD_SLOT_STATES.UNSAFE_CONTEXT,
      clientId: gov.clientId,
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  if (!effectiveConsent?.canRequestAds) {
    return {
      eligible: false,
      reason: 'consent_required',
      lifecycleState: AD_SLOT_STATES.CONSENT_REQUIRED,
      state: AD_SLOT_STATES.CONSENT_REQUIRED,
      clientId: gov.clientId,
      slotId: '',
      requestNonPersonalizedAds: 1,
      nonPersonalized: true,
    };
  }

  if (!gov.hostAllowed) {
    return {
      eligible: false,
      reason: 'host_unverified',
      lifecycleState: AD_SLOT_STATES.HOST_UNVERIFIED,
      state: AD_SLOT_STATES.HOST_UNVERIFIED,
      clientId: gov.clientId,
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  if (!gov.idsMatch) {
    return {
      eligible: false,
      reason: 'publisher_client_mismatch',
      lifecycleState: AD_SLOT_STATES.ID_MISMATCH,
      state: AD_SLOT_STATES.ID_MISMATCH,
      clientId: gov.clientId,
      slotId: '',
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  const resolvedAccountVerified =
    accountVerified !== undefined ? Boolean(accountVerified) : Boolean(netCfg.adSenseAccountVerified);

  const stateEval = resolveAdSenseState({
    siteStatus: gov.siteStatus,
    accountVerified: resolvedAccountVerified,
    hostVerified: gov.hostAllowed,
    featureFlagEnabled: Boolean(featureFlagEnabled),
    verificationEnabled: gov.verificationEnabled,
  });

  const placementSpec = resolveAdSensePlacement(placement, netCfg);
  const resolvedSlotId = String(adUnitSlotId || placementSpec?.slotId || '').trim();

  if (!gov.clientId || !resolvedSlotId) {
    return {
      eligible: false,
      reason: 'slot_or_client_unconfigured',
      lifecycleState: AD_SLOT_STATES.UNCONFIGURED,
      state: AD_SLOT_STATES.UNCONFIGURED,
      clientId: gov.clientId,
      slotId: resolvedSlotId,
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  if (!stateEval.allowLiveAdRequests) {
    const lifecycleState = !resolvedAccountVerified
      ? AD_SLOT_STATES.ACCOUNT_UNVERIFIED
      : stateEval.state === 'SUSPENDED'
        ? AD_SLOT_STATES.SUSPENDED
        : AD_SLOT_STATES.REVIEW_PENDING;
    return {
      eligible: false,
      reason: stateEval.reason,
      lifecycleState,
      state: stateEval.state,
      clientId: gov.clientId,
      slotId: resolvedSlotId,
      requestNonPersonalizedAds: requestNpa,
      nonPersonalized: Boolean(requestNpa),
    };
  }

  return {
    eligible: true,
    reason: 'eligible',
    lifecycleState: AD_SLOT_STATES.ELIGIBLE,
    state: stateEval.state,
    clientId: gov.clientId,
    slotId: resolvedSlotId,
    requestNonPersonalizedAds: requestNpa,
    nonPersonalized: Boolean(requestNpa),
  };
}

export default evaluateAdSenseEligibility;
