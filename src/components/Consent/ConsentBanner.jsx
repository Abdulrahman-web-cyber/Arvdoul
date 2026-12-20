// src/components/Consent/ConsentBanner.jsx
//
// Accessible privacy & ad-consent banner / preferences dialog.
// Supports dual dark (#03071B) and light (#F6F8FC) themes, 44px touch targets,
// and direct links to /privacy and /cookies.

import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { useConsent } from '../../context/ConsentContext.jsx';
import { useTheme } from '../../context/ThemeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { cn } from '../../lib/utils';

const QUIET_AUTH_ROUTES = ['/splash', '/intro', '/login', '/signup', '/otp', '/verify-email', '/forgot-password', '/reset-password'];

export default function ConsentBanner() {
  const { pathname } = useLocation();
  const { theme } = useTheme();
  const isDark = theme !== 'light';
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

  useEffect(() => {
    setPersonalizedAds(Boolean(decision?.personalizedAds));
    setAnalytics(Boolean(decision?.analytics));
  }, [decision?.personalizedAds, decision?.analytics, preferencesOpen]);

  const lowerPath = String(pathname || '').toLowerCase();
  const isQuietAuthRoute = QUIET_AUTH_ROUTES.some((r) => lowerPath === r || lowerPath.startsWith(`${r}/`));

  if (!preferencesOpen && (!showBanner || isQuietAuthRoute)) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal={preferencesOpen ? 'true' : 'false'}
      aria-label="Privacy and Advertising Consent"
      className={cn(
        'fixed inset-x-0 bottom-0 z-[70] p-3 sm:p-4 pointer-events-none',
        preferencesOpen && 'inset-0 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm pointer-events-auto'
      )}
    >
      <div
        className={cn(
          'pointer-events-auto mx-auto w-full max-w-2xl rounded-2xl border shadow-2xl transition-colors',
          isDark
            ? 'bg-[#080F2E]/95 border-white/[0.12] text-slate-100'
            : 'bg-white/95 border-slate-200 text-slate-900'
        )}
      >
        <div className="p-4 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0"
                style={{ background: BRAND_GRADIENT }}
              >
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm sm:text-base font-bold tracking-tight">
                  Privacy &amp; Ad Preferences
                </h2>
                <p className={cn('text-xs sm:text-sm mt-1 leading-relaxed', isDark ? 'text-slate-300' : 'text-slate-600')}>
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

            {preferencesOpen && (
              <button
                type="button"
                onClick={closePreferences}
                aria-label="Close privacy preferences"
                className={cn(
                  'min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'text-slate-300 hover:bg-white/10' : 'text-slate-600 hover:bg-slate-100'
                )}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {preferencesOpen && (
            <div className={cn('mt-4 rounded-xl border p-3.5 space-y-3', isDark ? 'border-white/[0.08] bg-[#03071B]/60' : 'border-slate-200 bg-[#F6F8FC]')}>
              <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
                <div>
                  <span className="text-xs sm:text-sm font-semibold block">Essential Security &amp; Session</span>
                  <span className={cn('text-xs block', isDark ? 'text-slate-400' : 'text-slate-500')}>
                    Required for authentication, abuse prevention, and core navigation.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked
                  disabled
                  aria-label="Essential cookies always active"
                  className="mt-1 h-4 w-4 accent-arvdoul-purple"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
                <div>
                  <span className="text-xs sm:text-sm font-semibold block">Personalized Advertising</span>
                  <span className={cn('text-xs block', isDark ? 'text-slate-400' : 'text-slate-500')}>
                    Allows partner ads to reflect broader interests. Off serves non-personalized ads where permitted.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={personalizedAds}
                  onChange={(e) => setPersonalizedAds(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-arvdoul-purple"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer min-h-[44px]">
                <div>
                  <span className="text-xs sm:text-sm font-semibold block">Performance &amp; Reliability Analytics</span>
                  <span className={cn('text-xs block', isDark ? 'text-slate-400' : 'text-slate-500')}>
                    Helps measure page speed and fix stability issues cleanly.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={analytics}
                  onChange={(e) => setAnalytics(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-arvdoul-purple"
                />
              </label>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {preferencesOpen && decision?.state !== 'UNKNOWN' && (
              <button
                type="button"
                onClick={withdrawConsent}
                className={cn(
                  'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark
                    ? 'border-white/[0.14] text-slate-300 hover:bg-white/[0.06]'
                    : 'border-slate-300 text-slate-700 hover:bg-slate-100'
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
                  ? 'border-white/[0.14] text-slate-200 hover:bg-white/[0.06]'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-100'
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
                    ? 'border-white/[0.14] text-slate-200 hover:bg-white/[0.06]'
                    : 'border-slate-300 text-slate-700 hover:bg-slate-100'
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
                    ? 'border-white/[0.14] text-slate-100 hover:bg-white/[0.08]'
                    : 'border-slate-300 text-slate-800 hover:bg-slate-100'
                )}
              >
                Save Preferences
              </button>
            )}

            <button
              type="button"
              onClick={acceptAll}
              className="min-h-[44px] px-5 py-2 rounded-xl text-xs font-bold text-white shadow-md hover:opacity-95 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              style={{ background: BRAND_GRADIENT }}
            >
              Accept All
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
