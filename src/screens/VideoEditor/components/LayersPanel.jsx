// src/screens/VideoEditor/components/LayersPanel.jsx

import { useState, useEffect, useRef } from "react";
import PropTypes from 'prop-types';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Layers, Plus, GripVertical, Eye, EyeOff, MoreHorizontal,
  Video, Type, Image as ImageIcon, Star, Sliders, Music,
  Trash2, Copy, Lock, Unlock, ArrowUp, ArrowDown
} from 'lucide-react';
import { LazyImage } from '../../../components/Shared/LazyImage';
import { useTheme } from '../../../context/ThemeContext';
import { formatMinutesSeconds } from '../constants';

export default function LayersPanel({
  layers = [],
  selectedLayerId = null,
  onSelectLayer,
  onAddLayer,
  onToggleVisibility,
  onToggleLock,
  onDeleteLayer,
  onDuplicateLayer,
  onMoveLayer,
  opacity = 100,
  onOpacityChange
}) {
  const [activeMenuId, setActiveMenuId] = useState(null);
  const { isDark } = useTheme();
  const panelRef = useRef(null);
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';

  useEffect(() => {
    if (!activeMenuId) return;
    const onPointerDown = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        setActiveMenuId(null);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setActiveMenuId(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeMenuId]);

  const getLayerIcon = (type) => {
    switch (type) {
      case 'video':
        return <Video className="w-3.5 h-3.5 text-[var(--arv-info)]" />;
      case 'text':
        return <Type className="w-3.5 h-3.5 text-[var(--arv-success)]" />;
      case 'overlay':
        return <ImageIcon className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />;
      case 'sticker':
        return <Star className="w-3.5 h-3.5 text-[var(--arv-warning)]" />;
      case 'adjustment':
        return <Sliders className="w-3.5 h-3.5 text-[var(--arv-info)]" />;
      case 'audio':
        return <Music className="w-3.5 h-3.5 text-[var(--arv-error)]" />;
      default:
        return <Layers className="w-3.5 h-3.5 text-arv-ink-muted" />;
    }
  };

  return (
    <div
      ref={panelRef}
      className={`relative flex flex-col justify-between w-full h-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl overflow-hidden ${
        isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/10' : 'bg-white/95 border-arv-line'
      }`}
    >
      {/* Panel Header */}
      <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--arv-brand-violet)]" />
          <span className={`text-xs sm:text-sm font-bold tracking-wide ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
            Layers
          </span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono tabular-nums ${isDark ? 'bg-white/10 text-arv-ink-muted' : 'bg-arv-surface-inset text-arv-ink'}`}>
            {layers.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onAddLayer}
          aria-label="Add new track"
          title="Add New Track"
          className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all active:scale-95 shadow-sm ${focusRing} ${
            isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
          }`}
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Layer Stack */}
      <div className="flex-1 overflow-y-auto space-y-1.5 py-2.5 pr-1 max-h-[38vh] scrollbar-thin scrollbar-thumb-white/10">
        {layers.length === 0 && (
          <div className="py-8 text-center text-xs text-arv-ink-muted">
            No clips added yet.
          </div>
        )}
        <AnimatePresence>
          {layers.map((layer, index) => {
            const isSelected = selectedLayerId === layer.id;
            const isMenuOpen = activeMenuId === layer.id;

            return (
              <motion.div
                key={layer.id}
                layout
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                onClick={() => onSelectLayer?.(layer.id)}
                className={`group relative flex items-center justify-between p-2 rounded-xl transition-all duration-150 cursor-pointer border ${
                  isSelected
                    ? isDark
                      ? 'bg-gradient-to-r from-[color-mix(in_srgb,var(--arv-brand-violet)_50%,transparent)] to-[color-mix(in_srgb,var(--arv-info)_40%,transparent)] border-arvdoul-purple/80 shadow-sm ring-1 ring-arvdoul-purple/40'
                      : 'bg-arvdoul-purple/10 border-arvdoul-purple shadow-sm ring-1 ring-arvdoul-purple/30'
                    : isDark
                      ? 'bg-white/5 hover:bg-white/10 border-white/5 text-arv-ink-muted'
                      : 'bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink'
                }`}
              >
                {/* Left: Drag Handle & Thumbnail / Type Icon */}
                <div className="flex items-center gap-2 min-w-0">
                  <div className="text-arv-ink-muted group-hover:text-arv-ink-muted cursor-grab active:cursor-grabbing">
                    <GripVertical className="w-3.5 h-3.5" />
                  </div>

                  {/* Thumbnail or Icon Box */}
                  <div className={`w-8 h-8 rounded-lg overflow-hidden border flex items-center justify-center shrink-0 ${isDark ? 'bg-black/50 border-white/10' : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)] border-arv-line'}`}>
                    {layer.thumbnail ? (
                      <LazyImage
                        src={layer.thumbnail}
                        alt={layer.title || 'Layer thumbnail'}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      getLayerIcon(layer.type)
                    )}
                  </div>

                  {/* Name & Duration */}
                  <div className="min-w-0">
                    <div className={`text-xs font-semibold truncate flex items-center gap-1 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                      <span className="truncate">{layer.title || layer.text || layer.emoji || `Layer ${index + 1}`}</span>
                      {layer.locked && <Lock className="w-3 h-3 text-[var(--arv-warning)] shrink-0" />}
                    </div>
                    <div className="text-[10px] text-arv-ink-muted font-mono tabular-nums">
                      {layer.durationText || formatMinutesSeconds(layer.duration || 0)}
                    </div>
                  </div>
                </div>

                {/* Right: Visibility & Options Menu */}
                <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {/* Visibility Toggle */}
                  <button
                    type="button"
                    onClick={() => onToggleVisibility?.(layer.id)}
                    aria-pressed={layer.visible !== false}
                    aria-label={layer.visible !== false ? 'Hide Layer' : 'Show Layer'}
                    title={layer.visible !== false ? 'Hide Layer' : 'Show Layer'}
                    className={`min-w-[36px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors ${focusRing} ${
                      layer.visible !== false
                        ? isDark
                          ? 'text-arv-ink-muted hover:text-onmedia'
                          : 'text-arv-ink-secondary hover:text-arv-ink'
                        : isDark
                          ? 'text-arv-ink-secondary bg-white/5'
                          : 'text-arv-ink-muted bg-[color-mix(in_srgb,var(--arv-surface-secondary)_60%,transparent)]'
                    }`}
                  >
                    {layer.visible !== false ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-[var(--arv-error)]" />
                    )}
                  </button>

                  {/* Context Menu Button */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setActiveMenuId(isMenuOpen ? null : layer.id)}
                      aria-expanded={isMenuOpen}
                      aria-haspopup="menu"
                      aria-label="Layer options"
                      className={`min-w-[36px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors ${focusRing} ${
                        isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                      }`}
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>

                    {isMenuOpen && (
                      <div
                        role="menu"
                        className={`absolute right-0 top-full mt-1 w-40 rounded-xl backdrop-blur border shadow-2xl p-1 z-50 ${
                          isDark ? 'bg-arv-surface-raised border-white/15' : 'bg-white border-arv-line'
                        }`}
                      >
                        {index > 0 && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onMoveLayer?.(layer.id, -1);
                              setActiveMenuId(null);
                            }}
                            className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'}`}
                          >
                            <ArrowUp className="w-3.5 h-3.5 text-[var(--arv-info)]" />
                            <span>Bring Forward</span>
                          </button>
                        )}
                        {index < layers.length - 1 && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onMoveLayer?.(layer.id, 1);
                              setActiveMenuId(null);
                            }}
                            className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'}`}
                          >
                            <ArrowDown className="w-3.5 h-3.5 text-[var(--arv-info)]" />
                            <span>Send Backward</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onDuplicateLayer?.(layer.id);
                            setActiveMenuId(null);
                          }}
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'}`}
                        >
                          <Copy className="w-3.5 h-3.5 text-[var(--arv-info)]" />
                          <span>Duplicate</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onToggleLock?.(layer.id);
                            setActiveMenuId(null);
                          }}
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'}`}
                        >
                          {layer.locked ? (
                            <>
                              <Unlock className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
                              <span>Unlock</span>
                            </>
                          ) : (
                            <>
                              <Lock className="w-3.5 h-3.5 text-[var(--arv-warning)]" />
                              <span>Lock</span>
                            </>
                          )}
                        </button>
                        <div className={`border-t my-1 ${isDark ? 'border-white/10' : 'border-arv-line'}`} />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onDeleteLayer?.(layer.id);
                            setActiveMenuId(null);
                          }}
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] rounded-lg text-left ${focusRing}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Bottom Opacity Slider */}
      <div className={`pt-3 border-t ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
        <div className={`flex items-center justify-between text-xs mb-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
          <span className="font-semibold">Opacity</span>
          <span className="font-mono tabular-nums text-[var(--arv-brand-violet)] font-bold">{Math.round(opacity)}%</span>
        </div>
        <input
          aria-label="Opacity"
          type="range"
          min="0"
          max="100"
          value={opacity}
          onChange={(e) => onOpacityChange?.(parseInt(e.target.value, 10))}
          className={`w-full h-2 rounded-lg appearance-none cursor-pointer accent-arvdoul-purple ${focusRing} ${isDark ? 'bg-white/20' : 'bg-arv-surface-secondary'}`}
        />
      </div>
    </div>
  );
}

LayersPanel.propTypes = {
  layers: PropTypes.array,
  selectedLayerId: PropTypes.string,
  onSelectLayer: PropTypes.func,
  onAddLayer: PropTypes.func,
  onToggleVisibility: PropTypes.func,
  onToggleLock: PropTypes.func,
  onDeleteLayer: PropTypes.func,
  onDuplicateLayer: PropTypes.func,
  onMoveLayer: PropTypes.func,
  opacity: PropTypes.number,
  onOpacityChange: PropTypes.func,
};
