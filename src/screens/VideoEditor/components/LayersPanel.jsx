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
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500';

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
        return <Video className="w-3.5 h-3.5 text-indigo-400" />;
      case 'text':
        return <Type className="w-3.5 h-3.5 text-emerald-400" />;
      case 'overlay':
        return <ImageIcon className="w-3.5 h-3.5 text-arvdoul-purple-400" />;
      case 'sticker':
        return <Star className="w-3.5 h-3.5 text-amber-400" />;
      case 'adjustment':
        return <Sliders className="w-3.5 h-3.5 text-cyan-400" />;
      case 'audio':
        return <Music className="w-3.5 h-3.5 text-rose-400" />;
      default:
        return <Layers className="w-3.5 h-3.5 text-gray-400" />;
    }
  };

  return (
    <div
      ref={panelRef}
      className={`relative flex flex-col justify-between w-full h-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur-md shadow-2xl overflow-hidden ${
        isDark ? 'bg-[#080F2E]/90 border-white/10' : 'bg-white/95 border-slate-200'
      }`}
    >
      {/* Panel Header */}
      <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-arvdoul-purple-400" />
          <span className={`text-xs sm:text-sm font-bold tracking-wide ${isDark ? 'text-white' : 'text-slate-900'}`}>
            Layers
          </span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono tabular-nums ${isDark ? 'bg-white/10 text-gray-300' : 'bg-slate-100 text-slate-700'}`}>
            {layers.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onAddLayer}
          aria-label="Add new track"
          title="Add New Track"
          className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all active:scale-95 shadow-sm ${focusRing} ${
            isDark ? 'bg-white/10 hover:bg-white/20 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
          }`}
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Layer Stack */}
      <div className="flex-1 overflow-y-auto space-y-1.5 py-2.5 pr-1 max-h-[38vh] scrollbar-thin scrollbar-thumb-white/10">
        {layers.length === 0 && (
          <div className="py-8 text-center text-xs text-gray-400">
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
                      ? 'bg-gradient-to-r from-arvdoul-purple-900/50 to-indigo-900/40 border-arvdoul-purple-500/80 shadow-sm ring-1 ring-arvdoul-purple-400/40'
                      : 'bg-arvdoul-purple-500/10 border-arvdoul-purple-400 shadow-sm ring-1 ring-arvdoul-purple-400/30'
                    : isDark
                      ? 'bg-white/5 hover:bg-white/10 border-white/5 text-gray-300'
                      : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                }`}
              >
                {/* Left: Drag Handle & Thumbnail / Type Icon */}
                <div className="flex items-center gap-2 min-w-0">
                  <div className="text-gray-400 group-hover:text-gray-300 cursor-grab active:cursor-grabbing">
                    <GripVertical className="w-3.5 h-3.5" />
                  </div>

                  {/* Thumbnail or Icon Box */}
                  <div className={`w-8 h-8 rounded-lg overflow-hidden border flex items-center justify-center shrink-0 ${isDark ? 'bg-black/50 border-white/10' : 'bg-slate-200/70 border-slate-200'}`}>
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
                    <div className={`text-xs font-semibold truncate flex items-center gap-1 ${isDark ? 'text-white' : 'text-slate-900'}`}>
                      <span className="truncate">{layer.title || layer.text || layer.emoji || `Layer ${index + 1}`}</span>
                      {layer.locked && <Lock className="w-3 h-3 text-amber-400 shrink-0" />}
                    </div>
                    <div className="text-[10px] text-gray-400 font-mono tabular-nums">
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
                          ? 'text-gray-400 hover:text-white'
                          : 'text-slate-500 hover:text-slate-900'
                        : isDark
                          ? 'text-gray-600 bg-white/5'
                          : 'text-slate-400 bg-slate-200/60'
                    }`}
                  >
                    {layer.visible !== false ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-rose-400" />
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
                        isDark ? 'text-gray-400 hover:text-white' : 'text-slate-500 hover:text-slate-900'
                      }`}
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>

                    {isMenuOpen && (
                      <div
                        role="menu"
                        className={`absolute right-0 top-full mt-1 w-40 rounded-xl backdrop-blur-xl border shadow-2xl p-1 z-50 ${
                          isDark ? 'bg-[#080F2E] border-white/15' : 'bg-white border-slate-200'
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
                            className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-gray-300 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'}`}
                          >
                            <ArrowUp className="w-3.5 h-3.5 text-indigo-400" />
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
                            className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-gray-300 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'}`}
                          >
                            <ArrowDown className="w-3.5 h-3.5 text-indigo-400" />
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
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-gray-300 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'}`}
                        >
                          <Copy className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Duplicate</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onToggleLock?.(layer.id);
                            setActiveMenuId(null);
                          }}
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs rounded-lg text-left ${focusRing} ${isDark ? 'text-gray-300 hover:bg-white/10' : 'text-slate-700 hover:bg-slate-100'}`}
                        >
                          {layer.locked ? (
                            <>
                              <Unlock className="w-3.5 h-3.5 text-amber-400" />
                              <span>Unlock</span>
                            </>
                          ) : (
                            <>
                              <Lock className="w-3.5 h-3.5 text-amber-400" />
                              <span>Lock</span>
                            </>
                          )}
                        </button>
                        <div className={`border-t my-1 ${isDark ? 'border-white/10' : 'border-slate-200'}`} />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            onDeleteLayer?.(layer.id);
                            setActiveMenuId(null);
                          }}
                          className={`w-full min-h-[44px] flex items-center gap-2 px-2.5 py-2 text-xs text-rose-400 hover:bg-rose-500/20 rounded-lg text-left ${focusRing}`}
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
      <div className={`pt-3 border-t ${isDark ? 'border-white/10' : 'border-slate-200'}`}>
        <div className={`flex items-center justify-between text-xs mb-1 ${isDark ? 'text-gray-300' : 'text-slate-700'}`}>
          <span className="font-semibold">Opacity</span>
          <span className="font-mono tabular-nums text-arvdoul-purple-400 font-bold">{Math.round(opacity)}%</span>
        </div>
        <input
          aria-label="Opacity"
          type="range"
          min="0"
          max="100"
          value={opacity}
          onChange={(e) => onOpacityChange?.(parseInt(e.target.value, 10))}
          className={`w-full h-2 rounded-lg appearance-none cursor-pointer accent-arvdoul-purple-500 ${focusRing} ${isDark ? 'bg-white/20' : 'bg-slate-200'}`}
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
