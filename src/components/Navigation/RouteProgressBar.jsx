// src/components/Navigation/RouteProgressBar.jsx
//
// Inspired by Linear, Vercel, YouTube, and GitHub

import { useEffect, useState } from "react";
import { Loader2 } from 'lucide-react';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useDevLoadStatus } from '../../utils/devLoadDiagnostics.js';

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
  const devStatus = useDevLoadStatus();
  if (!isAnimating) return null;

  const devWaitText =
    import.meta.env.DEV && devStatus.enabled && devStatus.primaryWaitReason?.isSlow
      ? devStatus.primaryWaitReason.text
      : null;
  const displayLabel = devWaitText
    ? (label ? `${label} · ${devWaitText}` : devWaitText)
    : label;

  return (
    <div
      className="fixed top-0 left-0 right-0 pointer-events-none flex flex-col items-center select-none"
      style={{ zIndex: 'var(--arv-z-progress)' }}
      role="status"
      aria-live="polite"
      aria-label={displayLabel || "Loading"}
    >
      <div className="w-full h-[3px] bg-black/5 dark:bg-white/5 overflow-hidden">
        <div
          className="arv-progress-indeterminate h-full motion-safe:animate-pulse"
          style={{ background: BRAND_GRADIENT }}
        />
      </div>

      {displayLabel && (
        <div className="mt-2 px-3 py-1 rounded-xl arv-glass-c text-arv-ink shadow-sm text-xs font-medium flex items-center gap-2 max-w-[90vw]">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--arv-brand-violet)] motion-safe:animate-pulse shrink-0" />
          <span className="truncate">{displayLabel}</span>
        </div>
      )}
    </div>
  );
};

export const UnifiedSyncProgressBar = () => {
  const [activeSources, setActiveSources] = useState([]);

  useEffect(() => {
    // Keyed by source so two concurrent tasks cannot leave a stale entry: a
    // single `active: false` for a source removes only that source.
    const sources = new Map();
    const handleSync = (event) => {
      const source = String(event?.detail?.source || 'default');
      const active = Boolean(event?.detail?.active);
      const label = event?.detail?.label || null;
      if (active) sources.set(source, { source, label });
      else sources.delete(source);
      setActiveSources(Array.from(sources.values()));
    };
    window.addEventListener('arvdoul:sync_progress', handleSync);
    return () => window.removeEventListener('arvdoul:sync_progress', handleSync);
  }, []);

  if (activeSources.length === 0) return null;

  const label = activeSources.map((s) => s.label).filter(Boolean).join(' · ') || 'Working…';

  return (
    <>
      <RouteProgressBar isAnimating={true} />
      <div
        className="fixed left-1/2 -translate-x-1/2 z-[90] pointer-events-none"
        style={{ bottom: 'calc(84px + env(safe-area-inset-bottom, 0px))' }}
        role="status"
        aria-live="polite"
      >
        <div className="arv-glass-d flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] font-semibold text-arv-ink shadow-sm">
          <Loader2 className="w-3 h-3 animate-spin text-[var(--arv-brand-violet)]" aria-hidden="true" />
          <span className="max-w-[70vw] truncate">{label}</span>
        </div>
      </div>
    </>
  );
};

export default RouteProgressBar;
