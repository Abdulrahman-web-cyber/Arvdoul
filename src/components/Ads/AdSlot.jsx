// src/components/Ads/AdSlot.jsx
//
// Fail-closed, CLS-safe Google AdSense web placement wrapper.
// Enforces the 14-state slot lifecycle, feature flag `ads.adsense_web`,
// consent preferences, route exclusions, brand safety, and clean collapse.

import { useState, useEffect, useRef, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { cn } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useConsent } from '../../context/ConsentContext.jsx';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { adMobService, getAdNetworkConfig } from '../../services/adMobService.js';
import { adsenseLoaderService } from '../../services/adsenseLoaderService.js';
import {
  AD_SLOT_STATES,
  evaluateAdSenseEligibility,
} from '../../services/adsenseEligibilityEngine.js';
import { logger } from '../../utils/Logger.js';

export default function AdSlot({
  placement = 'home',
  adUnitSlotId = '',
  safetyContext = {},
  className = '',
  pushSlot = null,
  onStateChange = null,
  onUnfilled = null,
  onHidden = null,
  governanceOverrides = {},
  accountVerified = false,
}) {
  const location = useLocation();
  const { isDark } = useTheme();
  const { blurEnabled } = useAdaptiveMaterial();
  const { decision: consentDecision, openPreferences } = useConsent();
  const adsenseFlagEnabled = useFeatureFlag('ads.adsense_web');

  const [hidden, setHidden] = useState(false);
  const [configVersion, setConfigVersion] = useState(0);
  const [runtimeState, setRuntimeState] = useState(AD_SLOT_STATES.DISABLED);

  const insRef = useRef(null);
  const pushedKeyRef = useRef('');

  useEffect(() => {
    const unsub = adMobService.subscribeConfigChange?.(() => {
      pushedKeyRef.current = '';
      setConfigVersion((v) => v + 1);
    });
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, []);

  const eligibility = useMemo(() => {
    void configVersion;
    return evaluateAdSenseEligibility({
      placement,
      pathname: location.pathname,
      featureFlagEnabled: adsenseFlagEnabled,
      adNetworkConfig: getAdNetworkConfig(),
      adUnitSlotId,
      consentDecision,
      safetyContext,
      isAdHidden: hidden,
      governanceOverrides,
      accountVerified,
    });
  }, [
    configVersion,
    placement,
    location.pathname,
    adsenseFlagEnabled,
    adUnitSlotId,
    consentDecision,
    safetyContext,
    hidden,
    governanceOverrides,
    accountVerified,
  ]);

  useEffect(() => {
    if (!eligibility.eligible) {
      setRuntimeState(eligibility.lifecycleState);
      return;
    }
    setRuntimeState(AD_SLOT_STATES.RESERVED);
  }, [eligibility.eligible, eligibility.lifecycleState]);

  useEffect(() => {
    onStateChange?.(runtimeState, eligibility);
  }, [runtimeState, eligibility, onStateChange]);

  useEffect(() => {
    if (!eligibility.eligible) {
      return undefined;
    }

    let active = true;
    let statusObserver = null;
    let watchdog = null;
    const slotKey = `${eligibility.clientId}:${eligibility.slotId}:${eligibility.placement}`;

    adsenseLoaderService
      .loadScript({
        clientId: eligibility.clientId,
        allowScriptLoad: true,
        requestNonPersonalizedAds: eligibility.requestNonPersonalizedAds,
      })
      .then((ready) => {
        if (!active) return;
        if (!ready) {
          setRuntimeState(AD_SLOT_STATES.FAILED);
          onUnfilled?.(AD_SLOT_STATES.FAILED);
          return;
        }
        setRuntimeState(AD_SLOT_STATES.SDK_READY);
        const insEl = insRef.current;
        if (!insEl || pushedKeyRef.current === slotKey) return;
        try {
          const executor = typeof pushSlot === 'function' ? pushSlot : (el) => adMobService.pushAdSenseSlot(el);
          const ok = executor(insEl);
          if (!ok) {
            setRuntimeState(AD_SLOT_STATES.FAILED);
            onUnfilled?.(AD_SLOT_STATES.FAILED);
            return;
          }
          pushedKeyRef.current = slotKey;
          setRuntimeState(AD_SLOT_STATES.REQUESTED);
        } catch (err) {
          logger.warn('[AdSlot] AdSense push failed safely', { error: err?.message });
          setRuntimeState(AD_SLOT_STATES.FAILED);
          onUnfilled?.(AD_SLOT_STATES.FAILED);
        }
      });

    const insEl = insRef.current;
    if (insEl) {
      const checkStatus = () => {
        if (!active) return;
        const adStatus = insEl.getAttribute('data-ad-status');
        if (adStatus === 'filled') {
          if (watchdog) clearTimeout(watchdog);
          setRuntimeState(AD_SLOT_STATES.FILLED);
        } else if (adStatus === 'unfilled') {
          if (watchdog) clearTimeout(watchdog);
          setRuntimeState(AD_SLOT_STATES.UNFILLED);
          onUnfilled?.(AD_SLOT_STATES.UNFILLED);
        }
      };
      checkStatus();
      if (typeof MutationObserver !== 'undefined') {
        statusObserver = new MutationObserver(checkStatus);
        statusObserver.observe(insEl, {
          attributes: true,
          attributeFilter: ['data-ad-status', 'data-adsbygoogle-status'],
        });
      }
      watchdog = setTimeout(() => {
        if (!active) return;
        if (insEl.getAttribute('data-ad-status') !== 'filled') {
          setRuntimeState(AD_SLOT_STATES.UNFILLED);
          onUnfilled?.(AD_SLOT_STATES.UNFILLED);
        }
      }, 6500);
    }

    return () => {
      active = false;
      statusObserver?.disconnect();
      if (watchdog) clearTimeout(watchdog);
    };
  }, [eligibility, pushSlot, onUnfilled]);

  if (!eligibility.eligible) {
    return null;
  }

  if (
    runtimeState === AD_SLOT_STATES.UNFILLED ||
    runtimeState === AD_SLOT_STATES.FAILED ||
    runtimeState === AD_SLOT_STATES.SUPPRESSED
  ) {
    return null;
  }

  return (
    <aside
      aria-label="Sponsored advertisement"
      data-ad-slot-state={runtimeState}
      className={cn(
        'w-full rounded-2xl border my-4 overflow-hidden transition-colors',
        isDark
          ? blurEnabled
            ? 'bg-[#0A1332]/88 border-white/[0.09] text-slate-100'
            : 'bg-[#0B1435] border-white/[0.11] text-slate-100'
          : 'bg-white border-gray-200 text-gray-900',
        className
      )}
    >
      <div className="px-3.5 pt-2 pb-1 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-1.5">
          <span className="font-semibold text-arvdoul-indigo dark:text-[#A5B4FC]">Ad</span>
          <span aria-hidden="true">·</span>
          <span>Google AdSense</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={openPreferences}
            className="min-h-[44px] px-2 inline-flex items-center text-[11px] hover:underline cursor-pointer"
          >
            Privacy
          </button>
          <button
            type="button"
            onClick={() => {
              setHidden(true);
              onHidden?.();
            }}
            className="min-h-[44px] px-2 inline-flex items-center text-[11px] hover:underline cursor-pointer"
          >
            Hide
          </button>
        </div>
      </div>
      <div
        className="px-3 pb-3"
        style={{ minHeight: `${eligibility.minHeight || 112}px` }}
      >
        <ins
          ref={insRef}
          className="adsbygoogle block w-full"
          style={{ display: 'block', minHeight: `${eligibility.minHeight || 112}px` }}
          data-ad-client={eligibility.clientId}
          data-ad-slot={eligibility.slotId}
          data-ad-format={eligibility.adFormat || 'auto'}
          data-full-width-responsive="true"
        />
      </div>
    </aside>
  );
}
