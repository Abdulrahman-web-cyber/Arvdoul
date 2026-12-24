/**
 * CropTool.jsx - Professional Crop Tool Component
 * @description Provides image cropping with aspect ratios, zoom, and rotation
 * @module Shared/CropTool
 * @requires React, framer-motion, lucide-react, prop-types
 */

import { useState, useCallback, memo } from "react";
import { useTheme } from '../../context/ThemeContext';
import { BRAND_GRADIENT, brandRgba } from '../../design-system/tokens.js';
import PropTypes from "prop-types";
import { motion } from "framer-motion";
import {
  ZoomOut,
  ZoomIn,
  RotateCw,
  RotateCcw,
  FlipHorizontal,
  FlipVertical,
  Maximize,
  Grid3X3,
  RefreshCw,
} from "lucide-react";

// ARVDOUL Design System
const DNA_GRADIENT = BRAND_GRADIENT;
const DNA_SHADOW = `0 0 20px ${brandRgba(0.35)}`;

/**
 * Aspect ratio presets
 */
const ASPECT_RATIOS = [
  { id: 'free', label: 'Free', value: undefined, icon: Maximize },
  { id: 'square', label: '1:1', value: 1 / 1, icon: Grid3X3 },
  { id: 'portrait', label: '4:5', value: 4 / 5, icon: Grid3X3 },
  { id: 'landscape', label: '16:9', value: 16 / 9, icon: Grid3X3 },
  { id: 'story', label: '9:16', value: 9 / 16, icon: Grid3X3 },
  { id: 'photo', label: '3:2', value: 3 / 2, icon: Grid3X3 },
];

/**
 * Aspect ratio button component
 */
const AspectButton = memo(({
  ratio,
  isActive,
  onClick,
}) => {
    const { isDark } = useTheme();
  const Icon = ratio.icon || Maximize;
  
  return (
    <motion.button
      type="button"
      whileHover={{ scale: 1.05 }}
      whileTap={{ scale: 0.95 }}
      onClick={onClick}
      className={`
        relative min-h-[44px] flex flex-col items-center justify-center p-3 rounded-xl transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
        ${isActive
          ? 'bg-arvdoul-gradient text-onmedia shadow-lg'
          : isDark
            ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/20'
            : 'bg-arv-surface-inset text-arv-ink border border-arv-line hover:bg-[var(--arv-surface-pressed)]'
        }
      `}
      aria-label={`Set aspect ratio to ${ratio.label}`}
      aria-pressed={isActive}
    >
      <Icon className="w-5 h-5 mb-1" />
      <span className="text-[10px] font-medium">{ratio.label}</span>
      {isActive && (
        <motion.div
          layoutId="activeAspect"
          className="absolute inset-0 rounded-xl border-2 border-white/30"
          initial={false}
        />
      )}
    </motion.button>
  );
});

AspectButton.displayName = 'AspectButton';

AspectButton.propTypes = {
  ratio: PropTypes.object.isRequired,
  isActive: PropTypes.bool.isRequired,
  onClick: PropTypes.func.isRequired,
};

/**
 * Main CropTool component
 */
const CropTool = memo(({
  aspect,
  setAspect,
  zoom,
  onZoomChange,
  setCrop,
  setZoom,
  setCroppedAreaPixels,
  // Extended props
  onRotateLeft,
  onRotateRight,
  onFlipH,
  onFlipV,
  flipH = false,
  flipV = false,
}) => {
    const { isDark } = useTheme();
  const [showAdvanced, setShowAdvanced] = useState(false);
  
  const handleAspectChange = useCallback((newAspect) => {
    setAspect(newAspect);
  }, [setAspect]);

  const handleReset = useCallback(() => {
    setCrop?.({ x: 0, y: 0 });
    setZoom?.(1);
    setAspect(undefined);
    setCroppedAreaPixels?.(null);
  }, [setCrop, setZoom, setAspect, setCroppedAreaPixels]);

  const handleZoomChange = useCallback((value) => {
    onZoomChange?.(value);
  }, [onZoomChange]);

  return (
    <div className={`w-full space-y-4 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
      {/* Aspect Ratio Selection */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <span className={`text-xs font-semibold ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} uppercase tracking-wider`}>
            Aspect Ratio
          </span>
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            aria-expanded={showAdvanced}
            className={`min-h-[44px] px-2.5 flex items-center rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'text-[var(--arv-brand-violet)] hover:text-[var(--arv-brand-violet)]' : 'text-arvdoul-purple hover:underline'}`}
          >
            {showAdvanced ? 'Simple' : 'Advanced'}
          </button>
        </div>
        
        {showAdvanced ? (
          <div className="grid grid-cols-3 gap-2">
            {ASPECT_RATIOS.map((ratio) => (
              <AspectButton
                key={ratio.id}
                ratio={ratio}
                isActive={aspect === ratio.value}
                onClick={() => handleAspectChange(ratio.value)}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {ASPECT_RATIOS.slice(0, 4).map((ratio) => (
              <motion.button
                type="button"
                key={ratio.id}
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => handleAspectChange(ratio.value)}
                className={`
                  min-h-[44px] px-4 py-2 text-xs font-medium rounded-xl transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                  ${aspect === ratio.value
                    ? 'bg-arvdoul-gradient text-onmedia shadow-lg'
                    : isDark
                      ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-white/20'
                      : 'bg-arv-surface-inset text-arv-ink border border-arv-line hover:bg-[var(--arv-surface-pressed)]'
                  }
                `}
                aria-label={`Set aspect ratio to ${ratio.label}`}
                aria-pressed={aspect === ratio.value}
              >
                {ratio.label}
              </motion.button>
            ))}
          </div>
        )}
        
        {/* Current aspect indicator */}
        <div className="flex items-center justify-center gap-2 py-2">
          <Grid3X3 className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
          <span className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`}>
            {aspect ? ASPECT_RATIOS.find(r => r.value === aspect)?.label : 'Free'}
          </span>
        </div>
      </div>

      {/* Zoom Control */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className={`text-xs font-semibold ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} uppercase tracking-wider`}>
            Zoom
          </span>
          <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>
            {Math.round(zoom * 100)}%
          </span>
        </div>
        
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => handleZoomChange(Math.max(1, zoom - 0.1))}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 hover:bg-white/20' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border border-arv-line'}`}
            aria-label="Zoom out"
          >
            <ZoomOut className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'text-arv-ink-secondary'}`} />
          </button>
          
          <div className="relative flex-1 min-h-[44px] flex items-center rounded-full focus-within:ring-2 focus-within:ring-arvdoul-purple">
            <div className={`absolute inset-x-0 h-1.5 rounded-full ${isDark ? 'bg-white/10' : 'bg-black/5'} overflow-hidden`}>
              <motion.div
                className="h-full rounded-full"
                style={{
                  width: `${((zoom - 1) / 2) * 100}%`,
                  background: DNA_GRADIENT,
                  boxShadow: DNA_SHADOW,
                }}
                transition={{ duration: 0.1 }}
              />
            </div>
            <input
              type="range"
              min={1}
              max={3}
              step={0.01}
              value={zoom}
              onChange={(e) => handleZoomChange(Number(e.target.value))}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              aria-label="Zoom level"
            />
            <div
              className="absolute w-4 h-4 rounded-full bg-white shadow-lg pointer-events-none"
              style={{
                left: `calc(${((zoom - 1) / 2) * 100}% - 8px)`,
                boxShadow: DNA_SHADOW,
              }}
            />
          </div>
          
          <button
            type="button"
            onClick={() => handleZoomChange(Math.min(3, zoom + 0.1))}
            className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 hover:bg-white/20' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] border border-arv-line'}`}
            aria-label="Zoom in"
          >
            <ZoomIn className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]' : 'text-arv-ink-secondary'}`} />
          </button>
        </div>
      </div>

      {/* Rotation & Flip Controls */}
      {(onRotateLeft || onRotateRight || onFlipH || onFlipV) && (
        <div className="space-y-2">
          <span className={`text-xs font-semibold ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} uppercase tracking-wider`}>
            Adjust
          </span>
          
          <div className="flex items-center gap-2">
            {onRotateLeft && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.9 }}
                onClick={onRotateLeft}
                className={`min-h-[44px] flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 hover:bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'}`}
                aria-label="Rotate left 90 degrees"
              >
                <RotateCcw className="w-4 h-4" />
                <span className="text-xs tabular-nums">-90°</span>
              </motion.button>
            )}
            
            {onRotateRight && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.9 }}
                onClick={onRotateRight}
                className={`min-h-[44px] flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 hover:bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'}`}
                aria-label="Rotate right 90 degrees"
              >
                <RotateCw className="w-4 h-4" />
                <span className="text-xs tabular-nums">+90°</span>
              </motion.button>
            )}
          </div>
          
          <div className="flex items-center gap-2">
            {onFlipH && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.9 }}
                onClick={onFlipH}
                aria-pressed={flipH}
                className={`
                  min-h-[44px] flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                  ${flipH
                    ? isDark ? 'bg-arvdoul-purple/25 text-onmedia border border-arvdoul-purple/50' : 'bg-arvdoul-purple/10 text-arvdoul-purple border border-arvdoul-purple/30'
                    : isDark ? 'bg-white/10 hover:bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'
                  }
                `}
                aria-label="Flip horizontal"
              >
                <FlipHorizontal className="w-4 h-4" />
                <span className="text-xs">Flip H</span>
              </motion.button>
            )}
            
            {onFlipV && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.9 }}
                onClick={onFlipV}
                aria-pressed={flipV}
                className={`
                  min-h-[44px] flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                  ${flipV
                    ? isDark ? 'bg-arvdoul-purple/25 text-onmedia border border-arvdoul-purple/50' : 'bg-arvdoul-purple/10 text-arvdoul-purple border border-arvdoul-purple/30'
                    : isDark ? 'bg-white/10 hover:bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'
                  }
                `}
                aria-label="Flip vertical"
              >
                <FlipVertical className="w-4 h-4" />
                <span className="text-xs">Flip V</span>
              </motion.button>
            )}
          </div>
        </div>
      )}

      {/* Reset Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.02 }}
        whileTap={{ scale: 0.98 }}
        onClick={handleReset}
        className={`min-h-[44px] w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 hover:bg-white/20 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'}`}
      >
        <RefreshCw className="w-4 h-4" />
        <span className="text-sm font-medium">Reset Crop</span>
      </motion.button>
    </div>
  );
});

CropTool.displayName = 'CropTool';

CropTool.propTypes = {
  /** Current aspect ratio */
  aspect: PropTypes.number,
  /** Function to set aspect ratio */
  setAspect: PropTypes.func.isRequired,
  /** Current zoom level */
  zoom: PropTypes.number,
  /** Function to handle zoom change */
  onZoomChange: PropTypes.func,
  /** Function to set crop area */
  setCrop: PropTypes.func,
  /** Function to set zoom level */
  setZoom: PropTypes.func,
  /** Function to set cropped pixels */
  setCroppedAreaPixels: PropTypes.func,
  /** Function to rotate left */
  onRotateLeft: PropTypes.func,
  /** Function to rotate right */
  onRotateRight: PropTypes.func,
  /** Function to flip horizontal */
  onFlipH: PropTypes.func,
  /** Function to flip vertical */
  onFlipV: PropTypes.func,
  /** Current rotation angle */
  rotation: PropTypes.number,
  /** Whether horizontally flipped */
  flipH: PropTypes.bool,
  /** Whether vertically flipped */
  flipV: PropTypes.bool,
};

export default CropTool;