// src/components/Navigation/RouteProgressBar.jsx
//
// Inspired by Linear, Vercel, YouTube, and GitHub

import { useEffect, useState } from "react";
import { BRAND_GRADIENT } from '../../design-system/tokens.js';

/**
 * RouteProgressBar - an indeterminate activity line. Route lazy-loading has no
 * measurable percentage, so the UI must not invent one.
 */
export const RouteProgressBar = ({ isAnimating = true }) => {
  if (!isAnimating) return null;

  return (
    <div
      className="fixed top-0 left-0 right-0 pointer-events-none h-[2.5px] overflow-hidden"
      style={{ zIndex: 'var(--arv-z-progress)' }}
      aria-hidden="true"
    >
      <div
        className="arv-progress-indeterminate h-full motion-safe:animate-pulse"
        style={{ background: BRAND_GRADIENT }}
      />
    </div>
  );
};

/**
 * TopAppLoadingBanner - an indeterminate top activity line plus an optional
 * label. It never reports a fabricated completion percentage.
 */
export const TopAppLoadingBanner = ({ isAnimating = true, label = null }) => {
  if (!isAnimating) return null;

  return (
    <div
      className="fixed top-0 left-0 right-0 pointer-events-none flex flex-col items-center select-none"
      style={{ zIndex: 'var(--arv-z-progress)' }}
      role="status"
      aria-live="polite"
      aria-label={label || "Loading"}
    >
      <div className="w-full h-[3px] bg-black/5 dark:bg-white/5 overflow-hidden">
        <div
          className="arv-progress-indeterminate h-full motion-safe:animate-pulse"
          style={{ background: BRAND_GRADIENT }}
        />
      </div>

      {label && (
        <div className="mt-2 px-3 py-1 rounded-full arv-surface-overlay text-[var(--arv-text-primary)] shadow-sm text-xs font-medium flex items-center gap-2">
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
