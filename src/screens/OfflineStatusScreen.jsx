import { logger as __log } from '../utils/Logger.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { WifiOff, Wifi, RefreshCw, Clock, CheckCircle2, ArrowLeft, GitMerge } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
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
  const { tier: materialTier, blurEnabled } = useAdaptiveMaterial();
  const [status, setStatus] = useState({ isOnline: true, isSyncing: false, pendingCount: 0, lastSyncTime: null });

  useEffect(() => subscribeSyncStatus(setStatus), []);

  const { isOnline, isSyncing, pendingCount, lastSyncTime } = status;
  const Icon = isOnline ? Wifi : WifiOff;

  return (
    <div
      data-material-tier={materialTier}
      className={cn(
        'min-h-screen flex flex-col px-4 py-6 transition-colors',
        isDark ? 'text-white' : 'text-slate-900'
      )}
      style={{ background: brandCanvasBackground(isDark) }}
      aria-label="Connection and sync status"
      role="main"
    >
      <div className="max-w-md w-full mx-auto">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label="Go back"
          className={cn(
            'min-w-[44px] min-h-[44px] px-3 rounded-xl inline-flex items-center gap-2 text-sm font-semibold border transition-colors cursor-pointer',
            isDark ? 'bg-white/5 border-white/10 hover:bg-white/10 text-white' : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-900'
          )}
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back</span>
        </button>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center max-w-md w-full mx-auto pb-16">
        <div
          className={cn(
            'w-20 h-20 rounded-3xl flex items-center justify-center mb-5 border shadow-lg',
            isOnline
              ? (isDark ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400' : 'bg-emerald-50 border-emerald-200 text-emerald-600')
              : (isDark ? 'bg-purple-500/15 border-purple-500/35 text-purple-400 animate-pulse' : 'bg-purple-50 border-purple-200 text-purple-600 animate-pulse')
          )}
        >
          <Icon className="w-10 h-10" aria-hidden="true" />
        </div>

        <h1 className="text-2xl font-black tracking-tight mb-2">
          {isOnline ? "You're online" : "You're offline"}
        </h1>
        <p className={cn('text-sm mb-6 text-center', isDark ? 'text-slate-400' : 'text-slate-600')}>
          {isOnline
            ? 'Pending changes sync automatically.'
            : 'Queued changes will sync when your connection returns.'}
        </p>

        <div
          className={cn(
            'rounded-3xl border p-5 w-full shadow-xl space-y-3',
            blurEnabled && 'backdrop-blur-xl',
            isDark
              ? (blurEnabled ? 'bg-[#080F2E]/85 border-white/10' : 'bg-[#080F2E] border-white/10')
              : 'bg-white border-slate-200/90'
          )}
          aria-live="polite"
        >
          <div className="flex items-center gap-3">
            {pendingCount > 0 ? (
              <RefreshCw className={`w-4 h-4 text-arvdoul-purple ${isSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-500" aria-hidden="true" />
            )}
            <span className="font-semibold text-sm">
              {pendingCount > 0
                ? `${pendingCount} pending ${pendingCount === 1 ? 'change' : 'changes'}`
                : 'All changes synced'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Clock className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
            <span className={cn('text-xs', isDark ? 'text-slate-400' : 'text-slate-500')}>
              {isSyncing ? 'Syncing…' : `Last synced: ${formatTime(lastSyncTime)}`}
            </span>
          </div>

          <div className="pt-2 flex flex-col gap-2">
            {isOnline && pendingCount > 0 && !isSyncing && (
              <button
                type="button"
                onClick={() => syncQueue().catch((e) => {
                  __log.warn('Manual sync drain failed', e?.message);
                })}
                className="w-full min-h-[44px] rounded-2xl text-white px-4 py-2.5 text-sm font-bold shadow-md hover:opacity-95 transition-opacity focus:outline-none focus:ring-2 focus:ring-arvdoul-purple cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                Sync now
              </button>
            )}

            <button
              type="button"
              onClick={() => navigate('/conflicts')}
              className={cn(
                'w-full min-h-[44px] rounded-2xl border px-4 py-2.5 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer',
                isDark
                  ? 'bg-white/5 border-white/10 hover:bg-white/10 text-slate-200'
                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100 text-slate-700'
              )}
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
