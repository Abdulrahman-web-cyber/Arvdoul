import { useState } from "react";
import { useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Download, X, Share2, PlusSquare, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';
import { useConsent } from '../../context/ConsentContext.jsx';

// A floating install card must not cover the primary action inside a
// full-screen editor or an in-progress call. Those surfaces already own the
// viewport, so the prompt waits until the user returns to a browsing route.
const IMMERSIVE_ROUTE_PREFIXES = [
  '/create-post',
  '/create-story',
  '/video-editor',
  '/audio-editor',
  '/thumbnail-designer',
  '/call/',
  '/live/',
  '/chat/',
];

export function PWAInstallBanner() {
  const { isInstallable, isIOS, promptInstall, dismissPrompt } = usePWAInstall();
  const { showBanner: consentPending } = useConsent();
  const { pathname } = useLocation();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const immersiveRoute = IMMERSIVE_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix));

  // One onboarding interruption at a time: the privacy decision comes first.
  if (consentPending || immersiveRoute || (!isInstallable && !isIOS)) return null;

  const handleAction = async () => {
    if (isInstallable) {
      await promptInstall();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  return (
    <AnimatePresence>
      <motion.aside
        role="region"
        aria-label="Install Arvdoul App"
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 80, opacity: 0 }}
        transition={{ type: 'spring', damping: 25, stiffness: 300 }}
        className="fixed bottom-20 md:bottom-6 left-4 right-4 md:left-auto md:right-6 md:max-w-md z-40"
      >
        <div className="p-4 rounded-2xl arv-glass-d text-arv-ink dark:text-onmedia">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-xl bg-arvdoul-gradient flex items-center justify-center shadow-sm shrink-0">
                <Smartphone className="w-6 h-6 text-onmedia" />
              </div>
              <div>
                <h4 className="text-sm font-semibold tracking-tight text-arv-ink dark:text-onmedia">
                  Install Arvdoul
                </h4>
                <p className="text-xs text-arv-ink-secondary dark:text-arv-ink mt-0.5 leading-snug">
                  Get faster feeds, offline mode, and instant notification alerts.
                </p>
              </div>
            </div>

            <button
              id="pwa-dismiss-btn"
              type="button"
              onClick={dismissPrompt}
              aria-label="Dismiss app install banner"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-arv-ink-muted hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              id="pwa-later-btn"
              type="button"
              onClick={dismissPrompt}
              className="min-h-[40px] px-3 text-[13px] font-medium text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink rounded-lg transition-colors"
            >
              Not now
            </button>
            <button
              id="pwa-install-action-btn"
              type="button"
              onClick={handleAction}
              className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-arvdoul-gradient px-4 text-[13px] font-semibold text-onmedia transition-[filter,transform] hover:brightness-105 active:scale-[0.98]"
            >
              <Download className="w-3.5 h-3.5" />
              Install App
            </button>
          </div>

          {/* iOS Safari Installation Steps Modal/Drawer */}
          {showIOSGuide && (
            <div className="mt-3 space-y-2 border-t border-arv-line pt-3 text-xs text-arv-ink-secondary">
              <p className="font-medium text-[var(--arv-brand-violet)]">To install on iOS Safari:</p>
              <ol className="list-decimal list-inside space-y-1 text-arv-ink-secondary">
                <li className="flex items-center gap-1.5">
                  <span>1. Tap the Share icon</span>
                  <Share2 className="w-3.5 h-3.5 text-[var(--arv-info)] inline" />
                  <span>in Safari's bottom toolbar</span>
                </li>
                <li className="flex items-center gap-1.5">
                  <span>2. Scroll and tap</span>
                  <strong className="flex items-center gap-1 font-medium text-arv-ink">
                    <PlusSquare className="w-3.5 h-3.5" /> Add to Home Screen
                  </strong>
                </li>
                <li>3. Tap <strong className="text-arv-ink">Add</strong> in the top-right corner</li>
              </ol>
            </div>
          )}
        </div>
      </motion.aside>
    </AnimatePresence>
  );
}

export default PWAInstallBanner;
