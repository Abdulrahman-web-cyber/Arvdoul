// src/components/Ads/AdSlot.jsx
//
// Policy-compliant Google AdSense slot wrapper.
// Automatically returns null on financial checkout routes (/coins, /wallet, etc.),
// auth/legal pages, unapproved sites, or unsafe contexts.

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { EyeOff, ShieldCheck } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useConsent } from '../../context/ConsentContext.jsx';
import { useFeatureFlag } from '../../hooks/useFeatureFlag.js';
import { getAdNetworkConfig } from '../../services/adMobService.js';
import { evaluateAdSenseEligibility } from '../../services/adsenseEligibilityEngine.js';
import { cn } from '../../lib/utils';

export default function AdSlot({
  placement = 'home',
  adUnitSlotId = '',
  safetyContext = {},
  pushSlot = null,
  onUnfilled = () => {},
  onHidden = () => {},
  format = 'auto',
  className = '',
}) {
  const { pathname } = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { decision: consentDecision } = useConsent();
  const adsenseWebEnabled = useFeatureFlag('ads.adsense_web');
  const insRef = useRef(null);
  const pushedKeyRef = useRef('');
  const unfilledReportedRef = useRef(false);
  const [hidden, setHidden] = useState(false);

  const adNetworkConfig = getAdNetworkConfig();
  const eligibility = evaluateAdSenseEligibility({
    placement,
    pathname,
    featureFlagEnabled: adsenseWebEnabled,
    adNetworkConfig,
    adUnitSlotId,
    consentDecision,
    safetyContext,
  });

  useEffect(() => {
    unfilledReportedRef.current = false;
  }, [eligibility.eligible, eligibility.clientId, eligibility.slotId, placement]);

  useEffect(() => {
    if (hidden || !eligibility.eligible || !insRef.current) return undefined;

    const el = insRef.current;
    const signature = `${eligibility.clientId}:${eligibility.slotId}:${placement}`;
    if (pushedKeyRef.current !== signature) {
      pushedKeyRef.current = signature;
      if (typeof pushSlot === 'function') {
        pushSlot(el);
      }
    }

    const reportUnfilledOnce = () => {
      if (unfilledReportedRef.current) return;
      unfilledReportedRef.current = true;
      onUnfilled();
    };

    let observer = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => {
        const status = el.getAttribute('data-ad-status');
        if (status === 'unfilled') {
          reportUnfilledOnce();
        }
      });
      observer.observe(el, { attributes: true, attributeFilter: ['data-ad-status'] });
    }

    const timer = setTimeout(() => {
      const status = el.getAttribute('data-ad-status');
      const done = el.getAttribute('data-adsbygoogle-status');
      if (status === 'unfilled' || (!done && el.childElementCount === 0)) {
        reportUnfilledOnce();
      }
    }, 3500);

    return () => {
      clearTimeout(timer);
      if (observer) observer.disconnect();
    };
  }, [hidden, eligibility.eligible, eligibility.clientId, eligibility.slotId, placement, pushSlot, onUnfilled]);

  if (hidden || !eligibility.eligible) {
    return null;
  }

  const handleHide = () => {
    setHidden(true);
    onHidden();
  };

  return (
    <aside
      aria-label="Sponsored advertisement"
      className={cn(
        'w-full rounded-2xl border overflow-hidden my-4 transition-colors',
        isDark
          ? 'bg-arv-surface-raised border-white/[0.09] text-arv-ink-muted'
          : 'bg-white border-arv-line text-arv-ink',
        className
      )}
    >
      <div className={cn('px-3.5 py-2 border-b flex items-center justify-between text-[11px]', isDark ? 'border-white/[0.06] text-arv-ink-muted' : 'border-arv-line text-arv-ink-secondary')}>
        <span className="inline-flex items-center gap-1.5 font-medium">
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--arv-info)]" aria-hidden="true" />
          <span>Sponsored · Partner Ad</span>
        </span>
        <button
          type="button"
          onClick={handleHide}
          aria-label="Hide advertisement"
          className={cn(
            'min-h-[32px] px-2 rounded-lg inline-flex items-center gap-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark ? 'hover:bg-white/[0.08] text-arv-ink-muted' : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary'
          )}
        >
          <EyeOff className="w-3 h-3" aria-hidden="true" />
          <span>Hide</span>
        </button>
      </div>
      <div className="p-2 min-h-[90px] flex items-center justify-center">
        <ins
          ref={insRef}
          className="adsbygoogle"
          style={{ display: 'block', width: '100%' }}
          data-ad-client={eligibility.clientId}
          data-ad-slot={eligibility.slotId}
          data-ad-format={format}
          data-full-width-responsive="true"
        />
      </div>
    </aside>
  );
}
