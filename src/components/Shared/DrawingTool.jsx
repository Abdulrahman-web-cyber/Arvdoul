// src/components/Shared/DrawingTool.jsx
//
// Premium freehand drawing controls: brush color presets, size, eraser,
// undo/clear. Controlled component — integrates with the ImageEditor canvas
// drawing engine (drawColor / drawBrushSize / tool mode).

import { useState, useEffect } from "react";
import { Brush, Eraser, Undo2, Trash2 } from 'lucide-react';
import { cn } from '../../lib/utils';

const COLOR_PRESETS = [
  '#FFFFFF', '#000000', '#FF3B30', '#FF9500', '#FFCC00',
  '#34C759', '#00C7BE', '#007AFF', '#AF52DE', '#FF2D55',
];

export default function DrawingTool({
  color = '#FFFFFF',
  brushSize = 8,
  mode: controlledMode,
  onModeChange,
  onColorChange,
  onBrushSizeChange,
  onClear,
  onUndo,
  theme = 'dark',
  isDark,
}) {
  const dark = isDark ?? (theme === 'dark' || theme === 'midnight');
  const [internalMode, setInternalMode] = useState('draw'); // 'draw' | 'erase'
  const mode = controlledMode ?? internalMode;
  const setMode = (next) => {
    setInternalMode(next);
    onModeChange?.(next);
  };
  const [size, setSize] = useState(brushSize);

  useEffect(() => {
    setSize(brushSize);
  }, [brushSize]);

  const applySize = (v) => {
    setSize(v);
    onBrushSizeChange?.(v);
  };

  return (
    <div className={cn(
      'flex flex-col gap-3 p-3 rounded-xl border',
      dark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/15' : 'bg-white/95 border-arv-line'
    )}>
      {/* Mode toggle */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => { setMode('draw'); onBrushSizeChange?.(size); }}
          aria-pressed={mode === 'draw'}
          className={cn(
            'min-h-[44px] flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            mode === 'draw' ? 'bg-arvdoul-gradient text-onmedia shadow-sm' : dark ? 'bg-white/10 text-arv-ink-muted' : 'bg-arv-surface-inset text-arv-ink-secondary'
          )}
        >
          <Brush className="w-3.5 h-3.5" /> Draw
        </button>
        <button
          type="button"
          onClick={() => { setMode('erase'); }}
          aria-pressed={mode === 'erase'}
          className={cn(
            'min-h-[44px] flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            mode === 'erase' ? 'bg-arv-canvas-elevated text-onmedia' : dark ? 'bg-white/10 text-arv-ink-muted' : 'bg-arv-surface-inset text-arv-ink-secondary'
          )}
        >
          <Eraser className="w-3.5 h-3.5" /> Erase
        </button>
      </div>

      {/* Color presets */}
      <div className="grid grid-cols-5 gap-2">
        {COLOR_PRESETS.map((c) => (
          <button
            type="button"
            key={c}
            onClick={() => onColorChange?.(c)}
            aria-pressed={color === c}
            aria-label={`Brush color ${c}`}
            className={cn(
              "w-11 h-11 rounded-full border border-black/15 dark:border-white/15 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              color === c && (dark ? 'ring-2 ring-offset-2 ring-arvdoul-purple ring-offset-[var(--arv-surface-raised)]' : 'ring-2 ring-offset-2 ring-arvdoul-purple ring-offset-white')
            )}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>

      {/* Size slider */}
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={1}
          max={40}
          value={size}
          onChange={(e) => applySize(+e.target.value)}
          className="flex-1 min-h-[44px] accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          aria-label="Brush size"
        />
        <span className={cn('text-xs font-semibold w-9 text-right tabular-nums', dark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
          {size}px
        </span>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onUndo?.()}
          className={cn('min-h-[44px] flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', dark ? 'hover:bg-white/10 text-arv-ink-muted' : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary')}
        >
          <Undo2 className="w-3.5 h-3.5" /> Undo
        </button>
        <button
          type="button"
          onClick={() => onClear?.()}
          className={cn('min-h-[44px] flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple', 'text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]')}
        >
          <Trash2 className="w-3.5 h-3.5" /> Clear
        </button>
      </div>
    </div>
  );
}
