// src/services/adsenseEligibilityEngine.js
//
// Evaluates whether a given route, placement, consent state, governance state,
// and surrounding content context may legally and safely render a Google AdSense slot.

import { readAdSenseGovernanceConfig } from '../config/adsenseConfig.js';
import { resolveAdSenseState } from './adsenseEligibilityStateMachine.js';
import { evaluateAdSafety } from './adSafetyService.js';

const EXCLUDED_EXACT_ROUTES = new Set([
  '/coins',
  '/wallet',
  '/subscription',
  '/creator-payout',
  '/advertising',
  '/login',
  '/signup',
  '/intro',
  '/splash',
  '/otp',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
  '/privacy',
  '/terms',
  '/cookies',
  '/contact',
  '/about',
  '/help',
  '/settings',
]);

const EXCLUDED_PREFIXES = [
  '/admin',
  '/auth',
  '/messages',
  '/chat',
  '/call',
  '/settings',
  '/profile/settings',
  '/create-post',
  '/create-story',
  '/video-editor',
  '/audio-editor',
];

export function isExcludedAdSenseRoute(pathname = '') {
  const clean = String(pathname || '/').trim().toLowerCase().split('?')[0];
  if (!clean) return false;
  if (EXCLUDED_EXACT_ROUTES.has(clean)) return true;
  return EXCLUDED_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

function resolvePlacementSlot(placement, cfg) {
  if (!cfg) return '';
  const key = String(placement || 'home').trim().toLowerCase();
  if (key === 'search') return cfg.adSenseSlotSearch || cfg.adSenseSlotFeed || '';
  if (key === 'explore') return cfg.adSenseSlotExplore || cfg.adSenseSlotFeed || '';
  if (key === 'sparks' || key === 'videos' || key === 'reels') {
    return cfg.adSenseSlotSparks || cfg.adSenseSlotFeed || '';
  }
  if (key === 'coins') return cfg.adSenseSlotCoins || '';
  return cfg.adSenseSlotFeed || cfg.adSenseSlotSearch || '';
}

export function evaluateAdSenseEligibility({
  placement = 'home',
  pathname = '/',
  featureFlagEnabled = false,
  adNetworkConfig = null,
  adUnitSlotId = '',
  consentDecision = null,
  safetyContext = {},
} = {}) {
  if (isExcludedAdSenseRoute(pathname)) {
    return {
      eligible: false,
      reason: 'route_excluded',
      state: 'DISABLED',
      clientId: '',
      slotId: '',
      nonPersonalized: true,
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
      state: 'DISABLED',
      clientId: '',
      slotId: '',
      nonPersonalized: true,
    };
  }

  if (!consentDecision?.canRequestAds) {
    return {
      eligible: false,
      reason: 'consent_required',
      state: 'DISABLED',
      clientId: '',
      slotId: '',
      nonPersonalized: true,
    };
  }

  const netCfg = adNetworkConfig || {};
  const gov = readAdSenseGovernanceConfig({
    clientId: netCfg.adSenseClientId || undefined,
    publisherId: netCfg.adSensePublisherId || undefined,
    siteStatus: netCfg.adSenseSiteStatus || undefined,
    verificationEnabled: netCfg.adSenseVerificationEnabled || undefined,
  });

  const stateEval = resolveAdSenseState({
    siteStatus: gov.siteStatus,
    accountVerified: Boolean(netCfg.adSenseAccountVerified),
    hostVerified: gov.hostAllowed,
    featureFlagEnabled: Boolean(featureFlagEnabled),
    verificationEnabled: gov.verificationEnabled,
  });

  const resolvedSlotId = String(adUnitSlotId || resolvePlacementSlot(placement, netCfg) || '').trim();

  if (
    !gov.clientId ||
    !resolvedSlotId ||
    !gov.idsMatch ||
    !gov.hostAllowed ||
    gov.standalonePwa ||
    gov.offline ||
    !stateEval.allowLiveAdRequests
  ) {
    return {
      eligible: false,
      reason: !gov.clientId || !resolvedSlotId ? 'slot_or_client_unconfigured' : stateEval.reason,
      state: stateEval.state,
      clientId: gov.clientId,
      slotId: resolvedSlotId,
      nonPersonalized: Boolean(consentDecision?.requestNonPersonalizedAds),
    };
  }

  return {
    eligible: true,
    reason: 'eligible',
    state: stateEval.state,
    clientId: gov.clientId,
    slotId: resolvedSlotId,
    nonPersonalized: Boolean(consentDecision?.requestNonPersonalizedAds),
  };
}

export default evaluateAdSenseEligibility;
