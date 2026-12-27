// src/components/Consent/ConsentBanner.jsx
//
// Accessible privacy & ad-consent banner / preferences dialog.
// Supports dual dark (var(--arv-canvas)) and light (var(--arv-canvas)) themes, 44px touch targets,
// and direct links to /privacy and /cookies.

import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { useConsent } from '../../context/ConsentContext.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

// Auth flows and the legal documents themselves already own the consent
// decision; a fixed banner would only cover the page the user opened to read.
const QUIET_ROUTES = ['/splash', '/intro', '/login', '/signup', '/otp', '/verify-email', '/forgot-password', '/reset-password', '/privacy', '/terms', '/cookies'];
const PUBLIC_CONTENT_ROUTES = ['/about', '/contact', '/help'];

export default function ConsentBanner() {
  const { pathname } = useLocation();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const {
    decision,
    showBanner,
    preferencesOpen,
    openPreferences,
    closePreferences,
    acceptAll,
    acceptEssentialOnly,
    savePreferences,
    withdrawConsent,
  } = useConsent();

  const [personalizedAds, setPersonalizedAds] = useState(Boolean(decision?.personalizedAds));
  const [analytics, setAnalytics] = useState(Boolean(decision?.analytics));
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: preferencesOpen,
    onClose: closePreferences,
  });

  useEffect(() => {
    setPersonalizedAds(Boolean(decision?.personalizedAds));
    setAnalytics(Boolean(decision?.analytics));
  }, [decision?.personalizedAds, decision?.analytics, preferencesOpen]);

  const lowerPath = String(pathname || '').toLowerCase();
  const isQuietRoute = QUIET_ROUTES.some((r) => lowerPath === r || lowerPath.startsWith(`${r}/`));
  const bannerVisible = preferencesOpen || (showBanner && !isQuietRoute);
  const needsFooterSpace = PUBLIC_CONTENT_ROUTES.some((r) => lowerPath === r || lowerPath.startsWith(`${r}/`));

  // Reserve space for the fixed banner so it cannot permanently cover a
  // public page's footer on a viewport that does not otherwise scroll.
  useEffect(() => {
    if (!bannerVisible || !needsFooterSpace) return undefined;
    document.body.classList.add('arv-consent-open');
    return () => document.body.classList.remove('arv-consent-open');
  }, [bannerVisible, needsFooterSpace]);

  if (!bannerVisible) {
    return null;
  }

  const intro = (
    <div className="flex min-w-0 items-start gap-3">
      <div
        className="w-9 h-9 rounded-xl flex items-center justify-center text-onmedia shrink-0"
        style={{ background: BRAND_GRADIENT }}
      >
        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <h2 className="text-sm sm:text-base font-bold tracking-tight">
          Privacy &amp; Ad Preferences
        </h2>
        <p className={cn('text-xs sm:text-sm mt-1 leading-relaxed', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
          Arvdoul uses essential storage for session security and lets you choose how advertising and analytics cookies operate. Read our{' '}
          <Link
            to="/privacy"
            onClick={() => preferencesOpen && closePreferences()}
            className="underline font-medium hover:opacity-80"
          >
            Privacy Policy
          </Link>{' '}
          and{' '}
          <Link
            to="/cookies"
            onClick={() => preferencesOpen && closePreferences()}
            className="underline font-medium hover:opacity-80"
          >
            Cookie Policy
          </Link>
          .
        </p>
      </div>
    </div>
  );

  const preferencePanel = (
    <div className={cn('mt-4 rounded-xl border p-3.5 space-y-3', isDark ? 'border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)]' : 'border-arv-line bg-arv-canvas')}>
      <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
        <div>
          <span className="text-xs sm:text-sm font-semibold block">Essential Security &amp; Session</span>
          <span className={cn('text-xs block', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            Required for authentication, abuse prevention, and core navigation.
          </span>
        </div>
        <input
          type="checkbox"
          checked
          disabled
          aria-label="Essential cookies always active"
          className="mt-1 h-5 w-5 shrink-0 accent-arvdoul-purple"
        />
      </label>

      <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
        <div>
          <span className="text-xs sm:text-sm font-semibold block">Personalized Advertising</span>
          <span className={cn('text-xs block', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            Allows partner ads to reflect broader interests. Off serves non-personalized ads where permitted.
          </span>
        </div>
        <input
          type="checkbox"
          checked={personalizedAds}
          onChange={(e) => setPersonalizedAds(e.target.checked)}
          className="mt-1 h-5 w-5 shrink-0 accent-arvdoul-purple"
        />
      </label>

      <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
        <div>
          <span className="text-xs sm:text-sm font-semibold block">Performance &amp; Reliability Analytics</span>
          <span className={cn('text-xs block', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            Helps measure page speed and fix stability issues cleanly.
          </span>
        </div>
        <input
          type="checkbox"
          checked={analytics}
          onChange={(e) => setAnalytics(e.target.checked)}
          className="mt-1 h-5 w-5 shrink-0 accent-arvdoul-purple"
        />
      </label>
    </div>
  );

  const actions = (
    <div className={cn('flex flex-wrap items-center gap-2', preferencesOpen ? 'mt-4 justify-end' : 'shrink-0 sm:justify-end')}>
      {preferencesOpen && decision?.state !== 'UNKNOWN' && (
        <button
          type="button"
          onClick={withdrawConsent}
          className={cn(
            'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark
              ? 'border-white/[0.14] text-arv-ink-muted hover:bg-white/[0.06]'
              : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
          )}
        >
          Withdraw Consent
        </button>
      )}

      <button
        type="button"
        onClick={acceptEssentialOnly}
        className={cn(
          'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
          isDark
            ? 'border-white/[0.14] text-arv-ink-muted hover:bg-white/[0.06]'
            : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
        )}
      >
        Essential Only
      </button>

      {!preferencesOpen ? (
        <button
          type="button"
          onClick={openPreferences}
          className={cn(
            'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark
              ? 'border-white/[0.14] text-arv-ink-muted hover:bg-white/[0.06]'
              : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
          )}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Customize</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => savePreferences({ personalizedAds, analytics, adStorageGranted: true })}
          className={cn(
            'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark
              ? 'border-white/[0.14] text-arv-ink-muted hover:bg-white/[0.08]'
              : 'border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
          )}
        >
          Save Preferences
        </button>
      )}

      <button
        type="button"
        onClick={acceptAll}
        className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-onmedia shadow-md hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
        style={{ background: BRAND_GRADIENT }}
      >
        Accept All
      </button>
    </div>
  );

  return (
    <div
      ref={dialogRef}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
      role="dialog"
      aria-modal={preferencesOpen ? 'true' : 'false'}
      aria-label="Privacy and Advertising Consent"
      className={cn(
        'fixed inset-x-0 bottom-0 z-[70] p-3 sm:p-4 pointer-events-none',
        preferencesOpen && 'inset-0 flex items-end sm:items-center justify-center arv-media-overlay pointer-events-auto'
      )}
    >
      <div
        className={cn(
          'arv-glass-f pointer-events-auto mx-auto w-full rounded-2xl transition-colors',
          preferencesOpen ? 'max-w-2xl' : 'max-w-5xl',
          isDark ? 'text-arv-ink-muted' : 'text-arv-ink'
        )}
      >
        <div className={preferencesOpen ? 'p-4 sm:p-6' : 'p-3.5 sm:p-4'}>
          {preferencesOpen ? (
            <>
              <div className="flex items-start justify-between gap-3">
                {intro}
                <button
                  type="button"
                  onClick={closePreferences}
                  aria-label="Close privacy preferences"
                  className={cn(
                    'min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {preferencePanel}
              {actions}
            </>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {intro}
              {actions}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
