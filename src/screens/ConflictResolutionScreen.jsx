/**
 * Honest implementation: shows REAL unsynced local changes from the offline
 * queue (operations that have not been applied to the server yet). No
 * fabricated example conflicts — when there is nothing pending, the screen
 * says exactly that.
 *
 * Actions:
 *  - Keep Local (Retry) — leaves the operation queued; the app's online drain
 *    retries it automatically when connectivity returns.
 *  - Discard Local Change — removes the queued operation (the server copy,
 *    if any, wins).
 */
import { logger as __log } from '../utils/Logger.js';

import { useState, useEffect, useCallback } from "react";
import { ArrowLeft, GitMerge, Check, ShieldAlert, RefreshCw, Trash2, Loader2, Smartphone } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import ErrorState from '../design-system/ErrorState.jsx';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { syncQueue } from '../offline/syncEngine.js';
import { toast } from 'sonner';
import { raceWithTimeout } from '../utils/raceWithTimeout.js';

/** Human summary of an operation payload — real fields only. */
function summarizePayload(op) {
  const p = op.payload || {};
  const caption = p.caption || p.text || p.content || p.message || '';
  const title = p.title || p.name || p.packageId || '';
  if (caption) return String(caption);
  if (title) return String(title);
  const keys = Object.keys(p);
  if (keys.length === 0) return '(no details)';
  return keys.slice(0, 3).map((k) => `${k}: ${String(p[k]).slice(0, 40)}`).join(' • ');
}

export const ConflictResolutionScreen = () => {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { hasTopAppBar } = useLayoutChrome();

  const [conflicts, setConflicts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const loadConflicts = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const pending = await raceWithTimeout(
        offlineQueue.getPending(),
        8000,
        { timeoutError: 'Reading pending offline changes timed out.' }
      );
      setConflicts(
        pending.map((op) => ({
          id: String(op.id),
          opId: op.id,
          entityType: op.type,
          localData: {
            summary: summarizePayload(op),
            updatedAt: op.createdAt ? new Date(op.createdAt).toLocaleString() : '',
            attempts: op.attempts || 0,
          },
          resolved: false,
        }))
      );
    } catch (err) {
      __log.warn('Failed to load pending operations:', err);
      setConflicts([]);
      setLoadError('The pending-change queue could not be read on this device. Nothing was discarded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConflicts();
  }, [loadConflicts]);

  const handleResolve = async (conflictId, chosenResolution) => {
    const conflict = conflicts.find((c) => c.id === conflictId);
    if (!conflict) return;

    if (chosenResolution === 'Discard') {
      try {
        await offlineQueue.remove(conflict.opId);
        toast.success('Local change discarded');
      } catch (err) {
        __log.warn('Failed to discard queued change:', err);
        toast.error('Failed to discard the queued change');
        return;
      }
    } else {
      try {
        await syncQueue();
        toast.success('Local change kept — retrying the sync now');
      } catch (err) {
        __log.warn('Retry sync from conflict screen failed:', err);
        toast.info('Kept locally — will sync automatically when back online');
      }
    }

    setConflicts((prev) =>
      prev.map((c) =>
        c.id === conflictId
          ? { ...c, resolved: true, resolution: chosenResolution === 'Discard' ? 'Discarded local change' : 'Kept local change' }
          : c
      )
    );
  };

  const allResolved = conflicts.length > 0 && conflicts.every((c) => c.resolved);

  return (
    <div
      id="conflict-resolution-screen"
      className="arv-page min-h-[100dvh] pb-24 text-arv-ink transition-colors"
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <div className="p-4 md:p-8 max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-arv-line pb-4">
          {!hasTopAppBar && (
            <button
              type="button"
              id="btn-back-from-conflict"
              onClick={() => navigate(-1)}
              className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl px-3 text-sm font-semibold text-arv-ink-secondary transition-colors hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Back</span>
            </button>
          )}
          <div className="flex items-center gap-2 text-sm font-semibold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]">
            <GitMerge className="w-4 h-4" aria-hidden="true" />
            <span>Sync Conflict Manager</span>
          </div>
        </div>

        <div>
          <h1 className="text-2xl font-black tracking-tight">Resolve Version Collisions</h1>
          <p className="mt-1 text-sm text-arv-ink-secondary">
            Changes made while offline that have not reached the server yet. Review each one and decide whether to keep it or discard it.
          </p>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-arv-ink-muted" role="status">
            <Loader2 className="w-7 h-7 animate-spin text-arvdoul-purple" aria-hidden="true" />
            <span className="sr-only">Loading pending changes</span>
          </div>
        )}

        {!loading && loadError && (
          <ErrorState
            title="Could not read pending changes"
            message={loadError}
            onRetry={loadConflicts}
          />
        )}

        {!loading && !loadError && conflicts.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-14 h-14 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] flex items-center justify-center mb-4">
              <Check className="w-6 h-6 text-[var(--arv-success)]" />
            </div>
            <p className="font-bold mb-1">No sync conflicts detected</p>
            <p className="max-w-sm text-sm text-arv-ink-secondary">
              All local changes are in sync with the server. This screen only shows real unsynced operations from your device.
            </p>
          </div>
        )}

        {conflicts.map((conflict) => (
          <div
            key={conflict.id}
            id={`conflict-card-${conflict.id}`}
            className="arv-glass-c space-y-4 rounded-3xl p-5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-mono uppercase tracking-wider text-arvdoul-purple font-semibold">
                {conflict.entityType} — queued {conflict.localData.updatedAt}
              </span>
              {conflict.resolved && (
                <span className="inline-flex items-center gap-1 text-xs text-[var(--arv-success)] font-semibold bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] px-2.5 py-1 rounded-full">
                  <Check className="w-3 h-3" /> Resolved ({conflict.resolution})
                </span>
              )}
            </div>

            <div className="space-y-3 rounded-2xl border border-arv-line bg-arv-surface-inset p-4">
              <div className="flex items-center justify-between text-xs text-arv-ink-muted">
                <span className="font-semibold text-arvdoul-purple inline-flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                  Local unsynced change
                </span>
                <span className="font-mono tabular-nums">{conflict.localData.attempts} attempt(s)</span>
              </div>
              <p className="break-words rounded-xl border border-arv-line bg-arv-surface-raised p-3 text-sm text-arv-ink">
                {conflict.localData.summary}
              </p>
              {!conflict.resolved && (
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <button
                    type="button"
                    id={`btn-keep-local-${conflict.id}`}
                    onClick={() => handleResolve(conflict.id, 'Keep')}
                    className="flex-1 min-h-[44px] py-2.5 px-4 text-onmedia rounded-xl text-xs font-bold transition-opacity hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Keep &amp; Retry Sync
                  </button>
                  <button
                    type="button"
                    id={`btn-discard-${conflict.id}`}
                    onClick={() => handleResolve(conflict.id, 'Discard')}
                    className="flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-arv-line bg-arv-surface-inset px-4 py-2.5 text-xs font-bold text-[var(--arv-error)] transition-colors hover:border-[color-mix(in_srgb,var(--arv-error)_60%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] dark:text-[var(--arv-error)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Discard Local Change
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-arv-line bg-arv-surface-inset p-3 text-xs text-arv-ink-muted">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[var(--arv-warning)]" aria-hidden="true" />
              <span>
                The server has no record of this change yet. Keeping it queues it for the next automatic sync; discarding removes it from this device only.
              </span>
            </div>
          </div>
        ))}

        {allResolved && (
          <div className="pt-4 flex justify-end">
            <button
              type="button"
              id="btn-complete-conflict-resolution"
              onClick={() => navigate('/home')}
              className="min-h-[44px] px-6 py-2.5 text-onmedia font-bold rounded-xl text-sm transition-opacity hover:opacity-95 shadow-lg cursor-pointer"
              style={{ background: BRAND_GRADIENT }}
            >
              Done &amp; Return to Feed
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default ConflictResolutionScreen;
