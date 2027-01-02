import { logger as __log } from '../../utils/Logger.js';
import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { RefreshCw, Sparkles } from 'lucide-react';

export function SWUpdateBanner() {
  const [waitingWorker, setWaitingWorker] = useState(null);
  const [showUpdate, setShowUpdate] = useState(false);
  const acceptedRef = useRef(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    // Reload once the accepted worker takes control. Reloading from the
    // `controllerchange` event (rather than right after postMessage) avoids the
    // race where the old bundle reloads before the new worker has activated.
    const handleControllerChange = () => {
      if (acceptedRef.current) window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    let registration = null;
    let updateFoundHandler = null;
    let cancelled = false;

    const attachRegistration = (reg) => {
      if (!reg || cancelled) return;
      registration = reg;

      if (reg.waiting) {
        setWaitingWorker(reg.waiting);
        setShowUpdate(true);
      }

      updateFoundHandler = () => {
        const newWorker = reg.installing;
        if (!newWorker) return;

        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            setWaitingWorker(newWorker);
            setShowUpdate(true);
          }
        });
      };
      reg.addEventListener('updatefound', updateFoundHandler);
      // A tab that stays open across a deploy otherwise only learns about the
      // new worker when the browser happens to check. Ask for a check on mount;
      // the browser still controls the download/install lifecycle and the
      // banner still requires an explicit user reload.
      reg.update().catch((e) => {
        __log.warn('Service-worker update check failed', e?.message);
      });
    };

    // `getRegistration()` can return null at first paint because `main.jsx`
    // registers the worker on `window.load`, after this component mounts. Wait
    // for `ready` in that case, or the banner never attaches `updatefound` and
    // a later deploy can only be discovered by a visibility change.
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (cancelled) return;
      if (reg) {
        attachRegistration(reg);
        return;
      }
      return navigator.serviceWorker.ready
        .then((readyReg) => attachRegistration(readyReg))
        .catch((e) => __log.warn('Service-worker ready wait failed', e?.message));
    }).catch((e) => {
      __log.warn('Service-worker registration lookup failed', e?.message);
    });

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      if (registration && updateFoundHandler) {
        registration.removeEventListener('updatefound', updateFoundHandler);
      }
    };
  }, []);

  const handleUpdate = () => {
    if (!waitingWorker) return;
    acceptedRef.current = true;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  };

  if (!showUpdate) return null;

  return (
    <AnimatePresence>
      <motion.aside
        role="alert"
        aria-live="polite"
        initial={{ y: -60, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -60, opacity: 0 }}
        className="fixed top-4 left-4 right-4 md:left-auto md:right-6 md:max-w-sm z-50"
      >
        <div className="p-3.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-brand-violet)_90%,transparent)] border border-[color-mix(in_srgb,var(--arv-brand-violet)_40%,transparent)] text-onmedia shadow-2xl backdrop-blur flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-brand-violet)_80%,transparent)] text-[var(--arv-brand-violet)]">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-onmedia leading-tight">Update available</p>
              <p className="text-[11px] text-[color-mix(in_srgb,var(--arv-brand-violet)_80%,transparent)]">New features and performance updates ready.</p>
            </div>
          </div>

          <button
            id="sw-update-action-btn"
            type="button"
            onClick={handleUpdate}
            className="px-3 py-1 text-xs font-medium bg-white text-[var(--arv-brand-violet)] rounded-lg hover:bg-[var(--arv-surface-selected)] transition-colors flex items-center gap-1.5 shrink-0 shadow-sm active:scale-95"
          >
            <RefreshCw className="w-3 h-3" />
            Refresh
          </button>
        </div>
      </motion.aside>
    </AnimatePresence>
  );
}

export default SWUpdateBanner;
