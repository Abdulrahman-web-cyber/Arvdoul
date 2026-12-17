// src/components/Navigation/RouteProgressBar.jsx
//
// Inspired by Linear, Vercel, YouTube, and GitHub

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { BRAND_GRADIENT } from '../../design-system/tokens.js';

/**
 * RouteProgressBar - Mounts an unobtrusive glowing gradient line at the top of the screen
 * during route lazy-loading or background tasks.
 */
export const RouteProgressBar = ({ isAnimating = true }) => {
  const [progress, setProgress] = useState(25);

  useEffect(() => {
    if (!isAnimating) {
      setProgress(0);
      return undefined;
    }

    setProgress(25);
    const timer1 = setTimeout(() => setProgress(55), 150);
    const timer2 = setTimeout(() => setProgress(80), 400);
    const timer3 = setTimeout(() => setProgress(92), 900);

    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
      clearTimeout(timer3);
    };
  }, [isAnimating]);

  if (!isAnimating) return null;

  return (
    <div className="fixed top-0 left-0 right-0 z-[99999] pointer-events-none h-[2.5px] overflow-hidden" aria-hidden="true">
      <motion.div
        initial={{ width: '0%', opacity: 0 }}
        animate={{ width: `${progress}%`, opacity: 1 }}
        exit={{ width: '100%', opacity: 0 }}
        transition={{ ease: [0.16, 1, 0.3, 1], duration: 0.35 }}
        className="h-full"
        style={{ background: BRAND_GRADIENT }}
      />
    </div>
  );
};

/**
 * TopAppLoadingBanner - Unobtrusive, sleek banner at the top of the App
 * Appears ONLY while loading without covering entire screens or blocking user interactions.
 */
export const TopAppLoadingBanner = ({ isAnimating = true, label = null }) => {
  const [progress, setProgress] = useState(25);

  useEffect(() => {
    if (!isAnimating) {
      setProgress(0);
      return undefined;
    }
    setProgress(25);
    const timer1 = setTimeout(() => setProgress(55), 150);
    const timer2 = setTimeout(() => setProgress(80), 400);
    const timer3 = setTimeout(() => setProgress(92), 900);
    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
      clearTimeout(timer3);
    };
  }, [isAnimating]);

  if (!isAnimating) return null;

  return (
    <div
      className="fixed top-0 left-0 right-0 z-[99999] pointer-events-none flex flex-col items-center select-none"
      role="status"
      aria-live="polite"
      aria-label={label || "Loading"}
    >
      {/* 3px Ultra-crisp animated glowing progress bar */}
      <div className="w-full h-[3px] bg-black/5 dark:bg-white/5 overflow-hidden">
        <motion.div
          initial={{ width: '0%', opacity: 0 }}
          animate={{ width: `${progress}%`, opacity: 1 }}
          exit={{ width: '100%', opacity: 0 }}
          transition={{ ease: [0.16, 1, 0.3, 1], duration: 0.35 }}
          className="h-full"
          style={{ background: BRAND_GRADIENT }}
        />
      </div>

      {/* Floating subtle indicator pill - compact and unobtrusive */}
      {label && (
        <div className="mt-2 px-3 py-1 rounded-full bg-white/95 dark:bg-[#0B1435]/95 border border-slate-200 dark:border-white/15 shadow-lg text-slate-900 dark:text-white text-[11px] font-medium flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-violet-500 motion-safe:animate-pulse" />
          <span>{label}</span>
        </div>
      )}
    </div>
  );
};

export const UnifiedSyncProgressBar = () => {
  const [activeSources, setActiveSources] = useState([]);

  useEffect(() => {
    const sources = new Set();
    const handleSync = (event) => {
      const source = String(event?.detail?.source || 'default');
      const active = Boolean(event?.detail?.active);
      if (active) sources.add(source);
      else sources.delete(source);
      setActiveSources(Array.from(sources));
    };
    window.addEventListener('arvdoul:sync_progress', handleSync);
    return () => window.removeEventListener('arvdoul:sync_progress', handleSync);
  }, []);

  if (activeSources.length === 0) return null;
  return <RouteProgressBar isAnimating={true} />;
};

export default RouteProgressBar;
