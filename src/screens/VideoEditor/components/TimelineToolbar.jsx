// src/screens/VideoEditor/components/TimelineToolbar.jsx

import PropTypes from 'prop-types';
import {
  Undo2, Redo2, Trash2, Scissors, Copy,
  Magnet, ZoomIn, ZoomOut
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext';

export default function TimelineToolbar({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hasSelection,
  onDelete,
  onSplit,
  onDuplicate,
  isMagnetOn = true,
  onToggleMagnet,
  zoomLevel = 1,
  onZoomChange,
}) {
  const { isDark } = useTheme();
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';
  const neutralBtn = isDark
    ? 'text-arv-ink-muted hover:text-onmedia hover:bg-white/10'
    : 'text-arv-ink hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]';
  const disabledBtn = isDark
    ? 'text-arv-ink-secondary cursor-not-allowed opacity-50'
    : 'text-arv-ink-muted cursor-not-allowed opacity-50';

  return (
    <div
      role="toolbar"
      aria-label="Timeline actions"
      className={`flex items-center justify-between px-2.5 sm:px-3 py-1.5 rounded-2xl border backdrop-blur overflow-x-auto scrollbar-none gap-2 ${
        isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_85%,transparent)] border-white/10' : 'bg-white/95 border-arv-line'
      }`}
    >
      {/* Left Editing Tools */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo edit"
          title="Undo (Ctrl+Z)"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${canUndo ? neutralBtn : disabledBtn}`}
        >
          <Undo2 className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="Redo edit"
          title="Redo (Ctrl+Shift+Z)"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${canRedo ? neutralBtn : disabledBtn}`}
        >
          <Redo2 className="w-4 h-4" />
        </button>

        <div className={`w-[1px] h-5 mx-0.5 ${isDark ? 'bg-white/15' : 'bg-arv-surface-secondary'}`} />

        {/* Delete Selection */}
        <button
          type="button"
          onClick={onDelete}
          disabled={!hasSelection}
          aria-label="Delete selected clip"
          title="Delete selected clip (Delete/Backspace)"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${
            hasSelection
              ? 'text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]'
              : disabledBtn
          }`}
        >
          <Trash2 className="w-4 h-4" />
        </button>

        {/* Split Clip at Playhead */}
        <button
          id="editor-split-btn"
          type="button"
          onClick={onSplit}
          disabled={!hasSelection}
          aria-label="Split clip at playhead"
          title="Split clip at playhead (S)"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors active:scale-95 ${focusRing} ${
            hasSelection
              ? isDark
                ? 'text-[var(--arv-info)] hover:text-onmedia hover:bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)]'
                : 'text-[var(--arv-info)] hover:text-[var(--arv-info)] hover:bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)]'
              : disabledBtn
          }`}
        >
          <Scissors className="w-4 h-4" />
        </button>

        {/* Duplicate Clip */}
        <button
          type="button"
          onClick={onDuplicate}
          disabled={!hasSelection}
          aria-label="Duplicate selected clip"
          title="Duplicate selected clip"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${
            hasSelection
              ? isDark
                ? 'text-[var(--arv-info)] hover:bg-[color-mix(in_srgb,var(--arv-info)_20%,transparent)]'
                : 'text-[var(--arv-info)] hover:bg-[color-mix(in_srgb,var(--arv-info)_12%,transparent)]'
              : disabledBtn
          }`}
        >
          <Copy className="w-4 h-4" />
        </button>
      </div>

      {/* Right Tools: Magnet, Zoom Controls */}
      <div className="flex items-center gap-1 sm:gap-2 shrink-0">
        {/* Magnet / Snap */}
        <button
          type="button"
          onClick={onToggleMagnet}
          aria-pressed={isMagnetOn}
          aria-label={isMagnetOn ? 'Disable snapping' : 'Enable snapping'}
          title={isMagnetOn ? 'Snapping Enabled (M)' : 'Snapping Disabled'}
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${
            isMagnetOn
              ? 'text-[var(--arv-brand-violet)] bg-arvdoul-purple/20 ring-1 ring-arvdoul-purple/30'
              : neutralBtn
          }`}
        >
          <Magnet className="w-4 h-4" />
        </button>

        {/* Zoom Out */}
        <button
          type="button"
          onClick={() => onZoomChange?.(Math.max(0.5, Number((zoomLevel - 0.25).toFixed(2))))}
          aria-label="Zoom out timeline"
          title="Zoom Out Timeline"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${neutralBtn}`}
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>

        {/* Zoom Slider */}
        <input
          aria-label="Timeline zoom"
          type="range"
          min="0.5"
          max="3"
          step="0.1"
          value={zoomLevel}
          onChange={(e) => onZoomChange?.(parseFloat(e.target.value))}
          className={`w-16 sm:w-28 h-2 rounded-lg appearance-none cursor-pointer accent-arvdoul-purple ${focusRing} ${
            isDark ? 'bg-white/20' : 'bg-arv-surface-secondary'
          }`}
        />

        {/* Zoom In */}
        <button
          type="button"
          onClick={() => onZoomChange?.(Math.min(3, Number((zoomLevel + 0.25).toFixed(2))))}
          aria-label="Zoom in timeline"
          title="Zoom In Timeline"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors ${focusRing} ${neutralBtn}`}
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>

        <span
          aria-label="Timeline zoom percentage"
          className={`hidden sm:inline-block min-w-[3.25rem] text-right text-[11px] font-mono tabular-nums font-semibold ${
            isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
          }`}
        >
          {Math.round(zoomLevel * 100)}%
        </span>
      </div>
    </div>
  );
}

TimelineToolbar.propTypes = {
  canUndo: PropTypes.bool,
  canRedo: PropTypes.bool,
  onUndo: PropTypes.func,
  onRedo: PropTypes.func,
  hasSelection: PropTypes.bool,
  onDelete: PropTypes.func,
  onSplit: PropTypes.func,
  onDuplicate: PropTypes.func,
  isMagnetOn: PropTypes.bool,
  onToggleMagnet: PropTypes.func,
  zoomLevel: PropTypes.number,
  onZoomChange: PropTypes.func,
};
