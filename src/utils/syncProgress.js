// src/utils/syncProgress.js
//
// One event channel for app-wide background work (uploads, publishes).
// `UnifiedSyncProgressBar` (mounted in MainLayout) listens on it and shows a
// single honest, indeterminate activity line. Reusing that existing surface
// means a task that outlives its screen (e.g. a Vibe publish the user chose to
// continue in the background) stays visible without each feature inventing its
// own global indicator.

export const SYNC_PROGRESS_EVENT = 'arvdoul:sync_progress';

export function emitSyncProgress(source, active, label = null) {
  if (typeof window === 'undefined' || !source) return;
  window.dispatchEvent(
    new CustomEvent(SYNC_PROGRESS_EVENT, {
      detail: { source: String(source), active: Boolean(active), label: label ? String(label) : null },
    })
  );
}
