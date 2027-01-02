import { logger as __log } from '../utils/Logger.js';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { WifiOff, Wifi, RefreshCw, Clock, CheckCircle2, ArrowLeft, GitMerge } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import { subscribeSyncStatus, syncQueue } from '../offline/syncEngine.js';
import { cn } from '../lib/utils';

const formatTime = (ts) => {
  try { return new Date(ts).toLocaleTimeString(); } catch { return '—'; }
};

function connectionIconClass(isOnline, isDark) {
  if (!isOnline) {
    return isDark
      ? 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-brand-violet)_35%,transparent)] text-[var(--arv-brand-violet)] animate-pulse'
      : 'bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] animate-pulse';
  }
  return isDark
    ? 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] text-[var(--arv-success)]'
    : 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[var(--arv-success)] text-[var(--arv-success)]';
}

export default function OfflineStatusScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { tier: materialTier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();
  const [status, setStatus] = useState({ isOnline: true, isSyncing: false, pendingCount: 0, lastSyncTime: null });
  const [syncError, setSyncError] = useState(null);

  useEffect(() => subscribeSyncStatus(setStatus), []);

  const { isOnline, isSyncing, pendingCount, lastSyncTime } = status;
  const Icon = isOnline ? Wifi : WifiOff;
  const title = isOnline ? t('offline.titleOnline') : t('offline.titleOffline');
  const subtitle = isOnline ? t('offline.subtitleOnline') : t('offline.subtitleOffline');
  const pendingKey = pendingCount === 1 ? 'offline.pendingOne' : 'offline.pendingMany';
  const pendingText = pendingCount > 0 ? t(pendingKey, { count: pendingCount }) : t('offline.allSynced');
  const lastSyncText = isSyncing
    ? t('offline.syncing')
    : t('offline.lastSynced', { time: lastSyncTime ? formatTime(lastSyncTime) : t('offline.neverSynced') });
  const showManualSync = isOnline && pendingCount > 0 && !isSyncing;

  const handleManualSync = async () => {
    setSyncError(null);
    try {
      await syncQueue();
    } catch (e) {
      __log.warn('Manual sync drain failed', e?.message);
      setSyncError(t('offline.syncError'));
    }
  };

  return (
    <div
      data-material-tier={materialTier}
      className="arv-page flex min-h-[100dvh] flex-col px-4 py-6 text-arv-ink transition-colors"
      style={{ background: brandCanvasBackground(isDark) }}
      aria-label={t('offline.connectionStatus')}
      role="main"
    >
      <div className="max-w-md w-full mx-auto">
        {!hasTopAppBar && (
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label={t('common.goBack')}
            className="arv-glass-c inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-2 rounded-xl px-3 text-sm font-semibold text-arv-ink transition-colors hover:text-arvdoul-purple"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>{t('common.back')}</span>
          </button>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center justify-center max-w-md w-full mx-auto pb-16">
        <div
          className={cn(
            'w-20 h-20 rounded-3xl flex items-center justify-center mb-5 border shadow-lg',
            connectionIconClass(isOnline, isDark)
          )}
        >
          <Icon className="w-10 h-10" aria-hidden="true" />
        </div>

        <h1 className="text-2xl font-black tracking-tight mb-2">
          {title}
        </h1>
        <p className="mb-6 text-center text-sm text-arv-ink-secondary">
          {subtitle}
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
              {pendingText}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <Clock className="w-4 h-4 text-arvdoul-purple" aria-hidden="true" />
            <span className="text-xs text-arv-ink-muted">
              {lastSyncText}
            </span>
          </div>

          <div className="pt-2 flex flex-col gap-2">
            {showManualSync && (
              <button
                type="button"
                onClick={handleManualSync}
                className="w-full min-h-[44px] rounded-2xl text-onmedia px-4 py-2.5 text-sm font-bold shadow-md hover:opacity-95 transition-opacity focus:outline-none focus:ring-2 focus:ring-arvdoul-purple cursor-pointer"
                style={{ background: BRAND_GRADIENT }}
              >
                {t('offline.syncNow')}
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
              <span>{t('offline.inspectPending')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
