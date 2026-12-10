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
import { BRAND_GRADIENT, brandCanvasBackground } from '../design-system/tokens.js';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { cn } from '../lib/utils';
import { toast } from 'sonner';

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

  const [conflicts, setConflicts] = useState([]);
  const [loading, setLoading] = useState(true);

  const loadConflicts = useCallback(async () => {
    try {
      const pending = await offlineQueue.getPending();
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
      } catch {
        toast.error('Failed to discard the queued change');
        return;
      }
    } else {
      toast.info('Kept locally — will sync automatically when back online');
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
      className={cn(
        'min-h-screen transition-colors pb-24',
        isDark ? 'text-white' : 'text-slate-900'
      )}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <div className="p-4 md:p-8 max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className={cn(
          'flex items-center justify-between border-b pb-4',
          isDark ? 'border-white/10' : 'border-slate-200'
        )}>
          <button
            type="button"
            id="btn-back-from-conflict"
            onClick={() => navigate(-1)}
            className={cn(
              'min-h-[44px] px-3 rounded-xl flex items-center gap-2 text-sm font-semibold transition-colors cursor-pointer',
              isDark ? 'text-slate-300 hover:text-white hover:bg-white/5' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
            )}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </button>
          <div className="flex items-center gap-2 text-arvdoul-purple font-semibold text-sm">
            <GitMerge className="w-4 h-4" />
            <span>Sync Conflict Manager</span>
          </div>
        </div>

        <div>
          <h1 className="text-2xl font-black tracking-tight">Resolve Version Collisions</h1>
          <p className={cn('text-sm mt-1', isDark ? 'text-slate-400' : 'text-slate-600')}>
            Changes made while offline that have not reached the server yet. Review each one and decide whether to keep it or discard it.
          </p>
        </div>

        {loading && (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-7 h-7 animate-spin text-arvdoul-purple" />
          </div>
        )}

        {!loading && conflicts.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center mb-4">
              <Check className="w-6 h-6 text-emerald-500" />
            </div>
            <p className="font-bold mb-1">No sync conflicts detected</p>
            <p className={cn('text-sm max-w-sm', isDark ? 'text-slate-400' : 'text-slate-600')}>
              All local changes are in sync with the server. This screen only shows real unsynced operations from your device.
            </p>
          </div>
        )}

        {conflicts.map((conflict) => (
          <div
            key={conflict.id}
            id={`conflict-card-${conflict.id}`}
            className={cn(
              'border rounded-3xl p-5 space-y-4',
              isDark ? 'bg-[#080F2E] border-white/[0.08]' : 'bg-white border-slate-200 shadow-sm'
            )}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-mono uppercase tracking-wider text-arvdoul-purple font-semibold">
                {conflict.entityType} — queued {conflict.localData.updatedAt}
              </span>
              {conflict.resolved && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-500 font-semibold bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded-full">
                  <Check className="w-3 h-3" /> Resolved ({conflict.resolution})
                </span>
              )}
            </div>

            <div className={cn(
              'border rounded-2xl p-4 space-y-3',
              isDark ? 'bg-black/30 border-white/10' : 'bg-slate-50 border-slate-200'
            )}>
              <div className={cn('flex items-center justify-between text-xs', isDark ? 'text-slate-400' : 'text-slate-600')}>
                <span className="font-semibold text-arvdoul-purple inline-flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                  Local unsynced change
                </span>
                <span className="font-mono tabular-nums">{conflict.localData.attempts} attempt(s)</span>
              </div>
              <p className={cn(
                'text-sm p-3 rounded-xl border break-words',
                isDark ? 'text-slate-200 bg-[#03071B]/60 border-white/[0.08]' : 'text-slate-800 bg-white border-slate-200'
              )}>
                {conflict.localData.summary}
              </p>
              {!conflict.resolved && (
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <button
                    type="button"
                    id={`btn-keep-local-${conflict.id}`}
                    onClick={() => handleResolve(conflict.id, 'Keep')}
                    className="flex-1 min-h-[44px] py-2.5 px-4 text-white rounded-xl text-xs font-bold transition-opacity hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Keep &amp; Retry Sync
                  </button>
                  <button
                    type="button"
                    id={`btn-discard-${conflict.id}`}
                    onClick={() => handleResolve(conflict.id, 'Discard')}
                    className={cn(
                      'flex-1 min-h-[44px] py-2.5 px-4 rounded-xl text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer border',
                      isDark
                        ? 'bg-white/5 border-white/10 hover:bg-rose-500/20 hover:border-rose-500/35 text-rose-300'
                        : 'bg-white border-slate-200 hover:bg-rose-50 hover:border-rose-300 text-rose-600'
                    )}
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Discard Local Change
                  </button>
                </div>
              )}
            </div>

            <div className={cn(
              'flex items-start gap-2 text-xs border rounded-xl p-3',
              isDark ? 'text-slate-400 bg-black/20 border-white/[0.06]' : 'text-slate-600 bg-slate-50 border-slate-200'
            )}>
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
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
              className="min-h-[44px] px-6 py-2.5 text-white font-bold rounded-xl text-sm transition-opacity hover:opacity-95 shadow-lg cursor-pointer"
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
