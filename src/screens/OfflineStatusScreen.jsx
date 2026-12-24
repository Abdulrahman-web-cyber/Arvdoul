import { logger as __log } from '../utils/Logger.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { WifiOff, Wifi, RefreshCw, Clock, CheckCircle2, ArrowLeft, GitMerge } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import { subscribeSyncStatus, syncQueue } from '../offline/syncEngine.js';
import { cn } from '../lib/utils';

const formatTime = (ts) => {
  if (!ts) return 'Never';
  try { return new Date(ts).toLocaleTimeString(); } catch { return '—'; }
};

export default function OfflineStatusScreen() {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { tier: materialTier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const [status, setStatus] = useState({ isOnline: true, isSyncing: false, pendingCount: 0, lastSyncTime: null });
  const [syncError, setSyncError] = useState(null);

  useEffect(() => subscribeSyncStatus(setStatus), []);

  const { isOnline, isSyncing, pendingCount, lastSyncTime } = status;
  const Icon = isOnline ? Wifi : WifiOff;

  return (
    <div
      data-material-tier={materialTier}
      className="arv-page flex min-h-[100dvh] flex-col px-4 py-6 text-arv-ink transition-colors"
      style={{ background: brandCanvasBackground(isDark) }}
      aria-label="Connection and sync status"
      role="main"
    >
      <div className="max-w-md w-full mx-auto">
        {!hasTopAppBar && (
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Go back"
            className="arv-glass-c inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-2 rounded-xl px-3 text-sm font-semibold text-arv-ink transition-colors hover:text-arvdoul-purple"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Back</span>
          </button>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center justify-center max-w-md w-full mx-auto pb-16">
        <div
          className={cn(
            'w-20 h-20 rounded-3xl flex items-center justify-center mb-5 border shadow-lg',
            isOnline
              ? (isDark ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] text-[var(--arv-success)]' : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[var(--arv-success)] text-[var(--arv-success)]')
              : (isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_35%,transparent)] text-[var(--arv-brand-violet)] animate-pulse' : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] animate-pulse')
          )}
        >
          <Icon className="w-10 h-10" aria-hidden="true" />
        </div>

        <h1 className="text-2xl font-black tracking-tight mb-2">
          {isOnline ? "You're online" : "You're offline"}
        </h1>
        <p className="mb-6 text-center text-sm text-arv-ink-secondary">
          {isOnline
            ? 'Pending changes sync automatically.'
            : 'Queued changes will sync when your connection returns.'}
        </p>

        <div
          className="arv-glass-c w-full space-y-3 rounded-3xl p-5"
          aria-live="polite"
        >
          <div className="flex items-center gap-3">
            {pendingCount > 0 ? (
              <RefreshCw className={`w-4 h-4 text-arvdoul-purple ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[var(--arv-success)]" aria-hidden="true" />
            )}
            <span className="font-semibold text-sm">
              {pendingCount > 0
                ? `${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`
                : 'All changes synced'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Clock className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
            <span className="text-xs text-arv-ink-muted">
              {isSyncing ? 'Syncing…' : `Last synced: ${formatTime(lastSyncTime)}`}
            </span>
          </div>

          <div className="pt-2 flex flex-col gap-2">
            {isOnline && pendingCount > 0 && !isSyncing && (
              <button
                type="button"
                onClick={async () => {
                  setSyncError(null);
                  try {
                    await syncQueue();
                  } catch (e) {
                    __log.warn('Manual sync drain failed', e?.message);
                    setSyncError('Sync could not start. Your changes are still queued on this device.');
                  }
                }}
                className="w-full min-h-[44px] rounded-2xl text-onmedia px-4 py-2.5 text-sm font-bold shadow-md hover:opacity-95 transition-opacity focus:outline-none focus:ring-2 focus:ring-arvdoul-purple cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                Sync now
              </button>
            )}

            {syncError && (
              <p role="alert" className="text-center text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                {syncError}
              </p>
            )}

            <button
              type="button"
              onClick={() => navigate('/conflicts')}
              className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-arv-line bg-arv-surface-inset px-4 py-2.5 text-xs font-bold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
            >
              <GitMerge className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
              <span>Inspect Pending Operations</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
