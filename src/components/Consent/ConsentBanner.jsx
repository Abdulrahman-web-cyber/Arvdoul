// src/components/Consent/ConsentBanner.jsx
import { Link, useLocation } from 'react-router-dom';
import { ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useConsent } from '../../context/ConsentContext.jsx';
import { CONSENT_REGION_MODES } from '../../services/consentService.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { Dialog } from '../UI/Dialog.jsx';
import { cn } from '../../lib/utils';

const SUPPRESSED_PROMPT_PREFIXES = [
  '/',
  '/verify-email',
  '/otp-verification',
  '/setup-profile',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/admin',
];

function isPromptHiddenPath(pathname) {
  if (!pathname || pathname === '/') return true;
  return SUPPRESSED_PROMPT_PREFIXES.some(
    (p) => p !== '/' && (pathname === p || pathname.startsWith(`${p}/`))
  );
}

export default function ConsentBanner() {
  const { isDark } = useTheme();
  const location = useLocation();
  const {
    decision,
    preferencesOpen,
    openPreferences,
    closePreferences,
    acceptPersonalized,
    acceptNonPersonalized,
    rejectAll,
    withdraw,
  } = useConsent();

  const showFloatingBanner = Boolean(decision?.shouldPrompt && !isPromptHiddenPath(location.pathname));
  const isEeaTcf = decision?.regionMode === CONSENT_REGION_MODES.EEA_UK_CH_TCF_REQUIRED;

  const muted = isDark ? 'text-slate-400' : 'text-slate-600';

  return (
    <>
      {showFloatingBanner && !preferencesOpen && (
        <aside
          aria-label="Privacy and advertising consent notice"
          className={cn(
            'fixed bottom-3 left-3 right-3 sm:left-auto sm:right-5 sm:max-w-lg z-40 rounded-2xl border p-3.5 shadow-xl backdrop-blur-xl transition-colors',
            isDark
              ? 'bg-[#080F2E]/95 border-white/[0.12] text-slate-100'
              : 'bg-white/95 border-slate-200 text-slate-900'
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldCheck className="w-4 h-4 mt-0.5 text-arvdoul-purple shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs font-bold leading-snug">
                  Privacy &amp; Advertising Preferences
                </p>
                <p className={cn('text-[11px] leading-relaxed mt-0.5', muted)}>
                  Arvdoul uses essential storage for sign-in and offline safety. Choose whether
                  advertising partners may run personalized or non-personalized ads.{' '}
                  <Link to="/cookies" className="underline">
                    Cookie Policy
                  </Link>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => rejectAll('banner_dismiss')}
              aria-label="Reject optional advertising and dismiss notice"
              className={cn(
                'min-h-[44px] min-w-[44px] -mt-1.5 -mr-1.5 rounded-xl flex items-center justify-center shrink-0 cursor-pointer',
                isDark ? 'text-slate-400 hover:bg-white/10' : 'text-slate-500 hover:bg-slate-100'
              )}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => acceptPersonalized('banner')}
              className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer hover:opacity-95 transition-opacity"
              style={{ background: BRAND_GRADIENT }}
            >
              Accept Personalized
            </button>
            <button
              type="button"
              onClick={() => acceptNonPersonalized('banner')}
              className={cn(
                'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors',
                isDark
                  ? 'border-white/15 text-slate-200 hover:bg-white/10'
                  : 'border-slate-300 text-slate-800 hover:bg-slate-100'
              )}
            >
              Non-Personalized
            </button>
            <button
              type="button"
              onClick={() => rejectAll('banner')}
              className={cn(
                'min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition-colors',
                isDark
                  ? 'border-white/15 text-slate-300 hover:bg-white/10'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-100'
              )}
            >
              Reject
            </button>
            <button
              type="button"
              onClick={openPreferences}
              className={cn(
                'min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:underline',
                muted
              )}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Privacy Choices</span>
            </button>
          </div>
        </aside>
      )}

      <Dialog
        isOpen={preferencesOpen}
        onClose={closePreferences}
        title="Privacy & Advertising Choices"
        size="md"
      >
        <div className="space-y-4">
          <p className={cn('text-sm leading-relaxed', muted)}>
            Control how third-party advertising operates on Arvdoul. Essential storage required for
            authentication, security, and offline queuing remains active.
          </p>

          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs space-y-1',
              isDark ? 'bg-white/[0.04] border-white/10' : 'bg-slate-50 border-slate-200'
            )}
          >
            <p className="font-semibold">
              Current state: <span className="font-bold">{decision?.state || 'UNKNOWN'}</span>
            </p>
            <p className={muted}>
              Region policy: {decision?.regionMode || 'STANDARD'}
              {isEeaTcf
                ? ' · Verified IAB TCF v2.2 consent (Google Funding Choices) is required before ads load.'
                : ''}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => acceptPersonalized('dialog')}
              className="min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-bold text-white cursor-pointer hover:opacity-95"
              style={{ background: BRAND_GRADIENT }}
            >
              Accept Personalized Ads
            </button>
            <button
              type="button"
              onClick={() => acceptNonPersonalized('dialog')}
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors',
                isDark
                  ? 'border-white/15 text-slate-100 hover:bg-white/10'
                  : 'border-slate-300 text-slate-900 hover:bg-slate-100'
              )}
            >
              Non-Personalized Ads Only
            </button>
            <button
              type="button"
              onClick={() => rejectAll('dialog')}
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors',
                isDark
                  ? 'border-white/15 text-slate-200 hover:bg-white/10'
                  : 'border-slate-300 text-slate-800 hover:bg-slate-100'
              )}
            >
              Reject Advertising
            </button>
            <button
              type="button"
              onClick={() => withdraw('dialog')}
              className={cn(
                'min-h-[44px] px-4 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors text-rose-500 border-rose-500/30 hover:bg-rose-500/10'
              )}
            >
              Withdraw Previous Consent
            </button>
          </div>

          <div className={cn('pt-2 border-t flex flex-wrap items-center gap-4 text-xs', isDark ? 'border-white/10' : 'border-slate-200', muted)}>
            <Link to="/privacy" onClick={closePreferences} className="min-h-[44px] inline-flex items-center hover:underline">
              Privacy Policy
            </Link>
            <Link to="/cookies" onClick={closePreferences} className="min-h-[44px] inline-flex items-center hover:underline">
              Cookie &amp; Ad Policy
            </Link>
            <Link to="/terms" onClick={closePreferences} className="min-h-[44px] inline-flex items-center hover:underline">
              Terms of Service
            </Link>
          </div>
        </div>
      </Dialog>
    </>
  );
}
