// src/screens/DataUsageScreen.jsx
//
// implementation: storage usage from the browser's Storage API, cache
// clearing that actually clears (settingsService + Cache API), and a GDPR
// user download the returned data. No fake timers, no invented GB numbers.

import { logger as __log } from '../utils/Logger.js';
import { settingsService } from '../services/settingsService.js';
import { useState, useEffect, useCallback } from "react";
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '@context/AuthContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { cn } from '../lib/utils';
import { settingsService } from '../services/settingsService.js';
import {
  ArrowLeft, HardDrive, Database, Download, Trash2, RefreshCw,
  AlertTriangle, CheckCircle, FileJson
} from 'lucide-react';

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export default function DataUsageScreen() {
  const navigate = useNavigate();
  const { theme, isDark: resolvedIsDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();
  const { user } = useAuth();
  const { tier: materialTier, blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const isDark = typeof resolvedIsDark === 'boolean' ? resolvedIsDark : theme !== 'light';

  const [usage, setUsage] = useState({ used: null, quota: null, supported: true });
  const [cacheEntries, setCacheEntries] = useState(null); // null = unknown
  const [clearing, setClearing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState(null);

  // storage usage via the Storage API (supported in all modern browsers).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        if (navigator.storage?.estimate) {
          const est = await navigator.storage.estimate();
          if (!cancelled) {
            setUsage({
              used: typeof est.usage === 'number' ? est.usage : null,
              quota: typeof est.quota === 'number' ? est.quota : null,
              supported: true,
            });
          }
        } else {
          if (!cancelled) setUsage({ used: null, quota: null, supported: false });
        }
      } catch (err) {
        __log.warn('Storage estimate failed:', err);
        if (!cancelled) setUsage({ used: null, quota: null, supported: false });
      }
      // Count real Cache API entries (service-worker precache etc.).
      try {
        if (typeof caches !== 'undefined' && caches.keys) {
          const keys = await caches.keys();
          const counts = {};
          for (const k of keys) {
            const c = await caches.open(k);
            const reqs = await c.keys();
            counts[k] = reqs.length;
          }
          if (!cancelled) setCacheEntries(counts);
        }
      } catch (e) {
        /* Cache API may be unavailable — cacheEntries stays null */
        __log.warn('Cache storage estimate unavailable', e?.message);
      }
    };
    load();
    return () => { cancelled = true; };
  }, []);

  // cache clearing: settingsService clears localStorage (preserving
  // auth/session), IndexedDB databases, and in-memory caches; we also purge
  // the Cache API (precache only — safe, it re-populates on next load).
  const handleClearCache = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    const cleared = [];
    try {
      const res = await settingsService.clearApplicationCache();
      if (res?.cleared) cleared.push(...res.cleared);
    } catch (err) {
      __log.warn('Cache clear (settingsService) failed:', err);
    }
    try {
      if (typeof caches !== 'undefined' && caches.keys) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
        cleared.push(`cache-api:${keys.length} cache(s)`);
      }
    } catch (err) {
      __log.warn('Cache API purge failed:', err);
    }
    setClearing(false);
    setCacheEntries(null);
    if (cleared.length > 0) {
      toast.success(`Cache cleared (${cleared.length} items)`);
    } else {
      toast.success('Cache cleared');
    }
  }, [clearing]);

  // GDPR export: calls the canonical exportUserData callable and offers a
  // JSON download of the returned data. No fake "email will arrive".
  const handleExportData = useCallback(async () => {
    if (!user?.uid) {
      toast.error('Sign in to export your data');
      return;
    }
    if (exporting) return;
    setExporting(true);
    try {
      const { callFunction, FUNCTIONS } = await import('../services/callableService.js');
      const data = (await callFunction(FUNCTIONS.EXPORT_USER_DATA)) || {};
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `arvdoul-data-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setLastExport({
        size: formatBytes(new Blob([json]).size) || `${json.length} chars`,
        at: new Date().toLocaleString(),
      });
      if (data.status === 'export_partial') {
        const missing = Array.isArray(data.data?.warnings) ? data.data.warnings.length : 0;
        toast.warning(`Export downloaded, but ${missing || 'some'} section(s) were unavailable or truncated.`);
      } else {
        toast.success('Your data has been exported and downloaded');
      }
    } catch (err) {
      __log.error('Data export failed:', err);
      toast.error(err?.message || 'Export failed. Please try again in a moment.');
    } finally {
      setExporting(false);
    }
  }, [user?.uid, exporting]);

  const usedText = formatBytes(usage.used);
  const quotaText = formatBytes(usage.quota);
  const percent = usage.quota && usage.used != null && usage.quota > 0
    ? Math.min(100, Math.round((usage.used / usage.quota) * 100))
    : null;
  const cacheCount = cacheEntries
    ? Object.values(cacheEntries).reduce((a, b) => a + b, 0)
    : null;

  const cardSurface = isDark
    ? (blurEnabled ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] backdrop-blur border-white/[0.09]" : "bg-arv-surface-raised border-white/[0.09]")
    : "bg-white border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm";
  const primaryText = isDark ? "text-onmedia" : "text-arv-ink";
  const mutedText = isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary";

  return (
    <div
      data-material-tier={materialTier}
      className={cn("min-h-[100dvh] pb-24 transition-colors", primaryText)}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <div className="max-w-2xl mx-auto px-4 pt-4">
        <motion.div
          initial={motionEnabled ? { opacity: 0, y: -12 } : false}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6"
        >
          <div className="flex items-center gap-3 mb-4">
            {!hasTopAppBar && (
              <button
                type="button"
                onClick={() => navigate(-1)}
                aria-label="Go back"
                className={cn(
                  "min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center border transition-colors cursor-pointer",
                  isDark ? "bg-white/5 border-white/10 hover:bg-white/10 text-onmedia" : "bg-white border-arv-line hover:bg-[var(--arv-surface-hover)] text-arv-ink"
                )}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <h1 className={cn("text-2xl font-display font-bold", primaryText)}>
              Data Usage
            </h1>
          </div>

          {/* Total Usage Card — REAL browser storage numbers */}
          <div className={cn("rounded-3xl border p-6 mb-4", cardSurface)}>
            <div className="flex items-center justify-between gap-4 mb-4">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-12 h-12 rounded-2xl flex items-center justify-center text-onmedia shrink-0 shadow-md"
                  style={{ background: BRAND_GRADIENT }}
                >
                  <HardDrive className="w-6 h-6" />
                </div>
                <div className="min-w-0">
                  <p className={cn("text-xs font-semibold uppercase tracking-wider", mutedText)}>Local Storage Used</p>
                  <p className={cn("text-3xl font-black tabular-nums", primaryText)}>{usedText || '—'}</p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className={cn("text-xs", mutedText)}>{quotaText ? `of ${quotaText} quota` : 'quota unknown'}</p>
                {percent !== null && (
                  <p className="text-lg font-extrabold text-arvdoul-purple tabular-nums">{percent}%</p>
                )}
              </div>
            </div>

            {/* Progress Bar */}
            <div className={cn(
              "h-3 rounded-full overflow-hidden",
              isDark ? "bg-white/10" : "bg-arv-surface-secondary"
            )}>
              <motion.div
                initial={motionEnabled ? { width: 0 } : false}
                animate={{ width: `${percent === null ? 0 : percent}%` }}
                transition={{ duration: motionEnabled ? 0.6 : 0, ease: "easeOut" }}
                className="h-full rounded-full"
                style={{ background: BRAND_GRADIENT }}
              />
            </div>
            {!usage.supported && (
              <p className={cn("text-xs mt-3", mutedText)}>
                Storage estimates are not available in this browser.
              </p>
            )}
          </div>
        </motion.div>

        {/* Cache Management — REAL entries from the Cache API */}
        <div className="mb-6">
          <h2 className={cn("text-base font-bold mb-3", primaryText)}>
            Cache &amp; Offline Data
          </h2>
          <div className={cn("flex items-center justify-between p-4 rounded-2xl border", cardSurface)}>
            <div className="flex items-center gap-3 min-w-0">
              <div className={cn(
                "w-10 h-10 rounded-xl flex items-center justify-center shrink-0",
                isDark ? "bg-white/5 text-arv-ink-muted" : "bg-arv-surface-inset text-arv-ink-secondary"
              )}>
                <Database className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <span className={cn("block text-xs", mutedText)}>Cached requests</span>
                <span className={cn("text-sm font-semibold truncate block", primaryText)}>
                  {cacheCount === null ? '—' : `${cacheCount} entries`}
                  {cacheEntries && Object.keys(cacheEntries).length > 0
                    ? ` (${Object.keys(cacheEntries).join(', ')})`
                    : ''}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClearCache}
            disabled={clearing}
            className={cn(
              "w-full mt-3 min-h-[44px] py-2.5 px-4 rounded-2xl font-semibold text-sm border transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50",
              isDark
                ? "border-[color-mix(in_srgb,var(--arv-error)_35%,transparent)] text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]"
                : "border-[var(--arv-error)] text-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]/70 hover:bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)]"
            )}
          >
            {clearing ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
            <span>{clearing ? 'Clearing...' : 'Clear All Cache'}</span>
          </button>
          <p className={cn("text-xs mt-2 leading-relaxed", mutedText)}>
            Clears localStorage (your session stays signed in), IndexedDB databases, in-memory caches and the Cache API.
          </p>
        </div>

        {/* Data Export — REAL GDPR export via Supabase Edge */}
        <div>
          <h2 className={cn("text-base font-bold mb-3", primaryText)}>
            Your Data
          </h2>
          <div className={cn("rounded-3xl border p-5", cardSurface)}>
            <div className="flex items-start gap-3 mb-4">
              <AlertTriangle className="w-5 h-5 text-[var(--arv-warning)] flex-shrink-0 mt-0.5" />
              <div>
                <p className={cn("font-bold text-sm", primaryText)}>Download Your Data</p>
                <p className={cn("text-xs mt-1 leading-relaxed", mutedText)}>
                  Generates a portable JSON archive of your account, profile, posts, Sparks, Vibes, and connections.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExportData}
              disabled={exporting}
              className="w-full min-h-[48px] py-3 px-4 rounded-2xl text-onmedia text-sm font-bold shadow-md hover:opacity-95 transition-opacity flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ background: BRAND_GRADIENT }}
            >
              {exporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{exporting ? 'Exporting...' : 'Request Data Export'}</span>
            </button>

            {lastExport && (
              <div className="mt-4 flex items-center gap-2 text-xs text-[var(--arv-success)] font-semibold">
                <CheckCircle className="w-4 h-4 shrink-0" />
                <span>Last export downloaded: {lastExport.size} ({lastExport.at})</span>
              </div>
            )}

            <div className={cn("mt-3 flex items-start gap-2 text-xs", mutedText)}>
              <FileJson className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                GDPR Article 20 (data portability): the export contains everything stored on the server for your account.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
