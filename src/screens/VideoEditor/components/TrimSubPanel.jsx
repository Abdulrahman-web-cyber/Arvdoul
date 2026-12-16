// src/screens/VideoEditor/components/TrimSubPanel.jsx

import React from 'react';
import PropTypes from 'prop-types';
import { Scissors, Slice, SplitSquareVertical, Trash2, Plus, Minus, ChevronDown, Check } from "lucide-react";
import { formatTimecode } from '../constants';
import { LazyImage } from '../../../components/Shared/LazyImage';
import { useTheme } from '../../../context/ThemeContext';

export default function TrimSubPanel({
  selectedClip,
  activeSubAction = 'trim', // 'trim' | 'cut' | 'split' | 'delete'
  onSelectSubAction,
  startTime = 0,
  endTime = 0,
  duration = 0,
  onStartTimeChange,
  onEndTimeChange,
  speed = 1.0,
  onSpeedChange,
  isReverse = false,
  onToggleReverse,
  isFreezeFrame = false,
  onToggleFreezeFrame,
  isRippleEdit = true,
  onToggleRippleEdit,
  snapMode = 'Frame',
  onSelectSnapMode,
}) {
  const { isDark } = useTheme();
  const [showSnapMenu, setShowSnapMenu] = React.useState(false);
  const stripRef = React.useRef(null);
  const snapMenuRef = React.useRef(null);
  const hasClip = Boolean(selectedClip);
  const isLocked = Boolean(selectedClip?.locked);
  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500';

  React.useEffect(() => {
    if (!showSnapMenu) return;
    const onPointerDown = (e) => {
      if (snapMenuRef.current && !snapMenuRef.current.contains(e.target)) {
        setShowSnapMenu(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowSnapMenu(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showSnapMenu]);

  const startHandleDrag = (side) => (e) => {
    if (!hasClip || isLocked || !stripRef.current) return;
    e.preventDefault();
    const startX = e.clientX;
    const origStart = startTime;
    const origEnd = endTime;
    const width = Math.max(120, stripRef.current.getBoundingClientRect().width);
    const clipSpan = Math.max(1, origEnd - origStart, duration || 1);

    let lastVal = side === 'left' ? origStart : origEnd;
    const onMove = (ev) => {
      const deltaSec = ((ev.clientX - startX) / width) * clipSpan;
      if (side === 'left') {
        lastVal = Math.max(0, Math.min(origEnd - 0.5, Number((origStart + deltaSec).toFixed(2))));
        onStartTimeChange?.(lastVal, { commitHistory: false });
      } else {
        lastVal = Math.max(origStart + 0.5, Number((origEnd + deltaSec).toFixed(2)));
        onEndTimeChange?.(lastVal, { commitHistory: false });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (side === 'left') {
        onStartTimeChange?.(lastVal, { commitHistory: true });
      } else {
        onEndTimeChange?.(lastVal, { commitHistory: true });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleSliderKeyDown = (side) => (e) => {
    if (!hasClip || isLocked) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 1.0 : 0.1;
    const delta = e.key === 'ArrowLeft' ? -step : step;
    if (side === 'left') {
      const next = Math.max(0, Math.min(endTime - 0.5, Number((startTime + delta).toFixed(2))));
      onStartTimeChange?.(next, { commitHistory: true });
    } else {
      const next = Math.max(startTime + 0.5, Number((endTime + delta).toFixed(2)));
      onEndTimeChange?.(next, { commitHistory: true });
    }
  };

  const panelClass = isDark
    ? 'bg-[#080F2E]/90 border-white/10 text-gray-200'
    : 'bg-white/95 border-slate-200 text-slate-800';
  const subBtnInactive = isDark
    ? 'text-gray-300 hover:bg-white/10'
    : 'text-slate-700 hover:bg-slate-100';
  const stepperBoxClass = isDark
    ? 'bg-black/50 border-white/10 text-white'
    : 'bg-slate-100 border-slate-200 text-slate-900';
  const stepperBtnClass = isDark
    ? 'text-gray-400 hover:text-white hover:bg-white/10'
    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-200';

  return (
    <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur-md shadow-2xl ${panelClass}`}>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-center">
        {/* Left Sub-Action Buttons: Trim, Cut, Split, Delete */}
        <div className="lg:col-span-2 flex lg:flex-col gap-1.5 justify-between lg:justify-start">
          <button
            type="button"
            aria-pressed={activeSubAction === 'trim'}
            onClick={() => onSelectSubAction?.('trim')}
            className={`min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${focusRing} ${
              activeSubAction === 'trim'
                ? 'bg-arvdoul-purple-500/20 text-arvdoul-purple-400 border border-arvdoul-purple-500/50 shadow-xs'
                : subBtnInactive
            }`}
          >
            <Scissors className="w-4 h-4 text-arvdoul-purple-400" />
            <span>Trim</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubAction === 'cut'}
            onClick={() => onSelectSubAction?.('cut')}
            className={`min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${focusRing} ${
              activeSubAction === 'cut'
                ? 'bg-arvdoul-purple-500/20 text-arvdoul-purple-400 border border-arvdoul-purple-500/50'
                : subBtnInactive
            }`}
          >
            <Slice className="w-4 h-4 text-indigo-400" />
            <span>Cut</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubAction === 'split'}
            onClick={() => onSelectSubAction?.('split')}
            className={`min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${focusRing} ${
              activeSubAction === 'split'
                ? 'bg-arvdoul-purple-500/20 text-arvdoul-purple-400 border border-arvdoul-purple-500/50'
                : subBtnInactive
            }`}
          >
            <SplitSquareVertical className="w-4 h-4 text-cyan-400" />
            <span>Split</span>
          </button>

          <button
            type="button"
            aria-pressed={activeSubAction === 'delete'}
            onClick={() => onSelectSubAction?.('delete')}
            className={`min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-all ${focusRing} ${
              activeSubAction === 'delete'
                ? 'bg-rose-500/25 text-rose-400 border border-rose-500/50'
                : subBtnInactive
            }`}
          >
            <Trash2 className="w-4 h-4 text-rose-400" />
            <span>Delete</span>
          </button>
        </div>

        {/* Center: Filmstrip Trimmer & Start/End Timecode Pickers */}
        <div className="lg:col-span-7 flex flex-col space-y-3">
          {/* Top Numeric Time Steppers (Start, End, Duration) */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Start Stepper */}
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-medium text-gray-400">Start</span>
              <div className={`flex items-center border rounded-lg overflow-hidden ${stepperBoxClass}`}>
                <button
                  type="button"
                  disabled={!hasClip || isLocked}
                  aria-label="Decrease start time"
                  onClick={() => onStartTimeChange?.(Math.max(0, Number((startTime - 0.1).toFixed(2))))}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40 ${focusRing} ${stepperBtnClass}`}
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="px-2 py-1 font-mono tabular-nums text-[11px]">
                  {formatTimecode(startTime)}
                </span>
                <button
                  type="button"
                  disabled={!hasClip || isLocked}
                  aria-label="Increase start time"
                  onClick={() => onStartTimeChange?.(Math.min(endTime - 0.5, Number((startTime + 0.1).toFixed(2))))}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40 ${focusRing} ${stepperBtnClass}`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* End Stepper */}
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-medium text-gray-400">End</span>
              <div className={`flex items-center border rounded-lg overflow-hidden ${stepperBoxClass}`}>
                <button
                  type="button"
                  disabled={!hasClip || isLocked}
                  aria-label="Decrease end time"
                  onClick={() => onEndTimeChange?.(Math.max(startTime + 0.5, Number((endTime - 0.1).toFixed(2))))}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40 ${focusRing} ${stepperBtnClass}`}
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="px-2 py-1 font-mono tabular-nums text-[11px]">
                  {formatTimecode(endTime)}
                </span>
                <button
                  type="button"
                  disabled={!hasClip || isLocked}
                  aria-label="Increase end time"
                  onClick={() => onEndTimeChange?.(Number((endTime + 0.1).toFixed(2)))}
                  className={`min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40 ${focusRing} ${stepperBtnClass}`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Total Trimmed Duration Display */}
            <div className="flex items-center gap-1.5 text-xs">
              <span className="font-medium text-gray-400">Duration</span>
              <span className={`px-2.5 py-1.5 border border-arvdoul-purple-500/30 rounded-lg font-mono tabular-nums text-[11px] text-arvdoul-purple-400 font-bold ${isDark ? 'bg-black/50' : 'bg-arvdoul-purple-500/10'}`}>
                {formatTimecode(Math.max(0, endTime - startTime))}
              </span>
            </div>
          </div>

          {/* Interactive Graphic Filmstrip Frame with Handles */}
          <div ref={stripRef} className="relative h-14 sm:h-16 rounded-2xl bg-black border border-arvdoul-purple-500/80 overflow-hidden shadow-lg flex items-center p-1">
            {!hasClip && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400 z-10 pointer-events-none">
                Select a clip on the timeline to trim
              </div>
            )}
            {/* Filmstrip Repeating Video Frames Thumbnail Canvas */}
            <div className="absolute inset-1 flex overflow-hidden rounded-xl opacity-80">
              {Array.from({ length: 8 }).map((_, i) => (
                selectedClip?.thumbnail ? (
                  <LazyImage
                    key={i}
                    src={selectedClip.thumbnail}
                    alt="frame"
                    className="h-full flex-1 object-cover border-r border-black/40"
                  />
                ) : (
                  <div
                    key={i}
                    className="h-full flex-1 bg-gradient-to-br from-arvdoul-purple-900/50 to-slate-900/80 border-r border-black/40"
                  />
                )
              ))}
            </div>

            {/* Left Trim Bracket Handle */}
            <div
              role="slider"
              tabIndex={hasClip && !isLocked ? 0 : -1}
              aria-label="Trim clip start"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, Number((endTime - 0.5).toFixed(2)))}
              aria-valuenow={startTime}
              onKeyDown={handleSliderKeyDown('left')}
              onPointerDown={startHandleDrag('left')}
              className={`absolute left-1 top-1 bottom-1 w-4 bg-arvdoul-purple-600 rounded-l-lg flex items-center justify-center z-20 shadow-md border-r border-white/30 touch-none ${focusRing} ${hasClip && !isLocked ? 'cursor-ew-resize' : 'opacity-40 cursor-not-allowed'}`}
            >
              <div className="w-1 h-5 bg-white/90 rounded-full" />
            </div>

            {/* Right Trim Bracket Handle */}
            <div
              role="slider"
              tabIndex={hasClip && !isLocked ? 0 : -1}
              aria-label="Trim clip end"
              aria-valuemin={Number((startTime + 0.5).toFixed(2))}
              aria-valuemax={Math.max(Number((startTime + 0.5).toFixed(2)), Math.ceil(endTime + 60))}
              aria-valuenow={endTime}
              onKeyDown={handleSliderKeyDown('right')}
              onPointerDown={startHandleDrag('right')}
              className={`absolute right-1 top-1 bottom-1 w-4 bg-arvdoul-purple-600 rounded-r-lg flex items-center justify-center z-20 shadow-md border-l border-white/30 touch-none ${focusRing} ${hasClip && !isLocked ? 'cursor-ew-resize' : 'opacity-40 cursor-not-allowed'}`}
            >
              <div className="w-1 h-5 bg-white/90 rounded-full" />
            </div>
          </div>

          {/* Bottom Quick Controls: Ripple Edit & Snap */}
          <div className="flex items-center justify-between text-xs pt-1">
            <label className={`min-h-[44px] flex items-center gap-2 cursor-pointer select-none ${isDark ? 'text-gray-300 hover:text-white' : 'text-slate-700 hover:text-slate-900'}`}>
              <input
                type="checkbox"
                checked={isRippleEdit}
                onChange={onToggleRippleEdit}
                className={`w-4 h-4 rounded accent-arvdoul-purple-500 bg-black/50 border-white/20 ${focusRing}`}
              />
              <span className="font-semibold">Ripple Edit</span>
            </label>

            {/* Snap Mode Selector */}
            <div className="relative" ref={snapMenuRef}>
              <div className="flex items-center gap-1.5 text-gray-400">
                <span>Snap</span>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={showSnapMenu}
                  onClick={() => setShowSnapMenu((prev) => !prev)}
                  className={`min-h-[44px] flex items-center gap-1 px-3 py-1 rounded-lg border font-medium ${focusRing} ${stepperBoxClass}`}
                >
                  <span>{snapMode}</span>
                  <ChevronDown className="w-3 h-3 text-gray-400" />
                </button>
              </div>

              {showSnapMenu && (
                <div
                  role="menu"
                  className={`absolute right-0 bottom-full mb-1 w-36 rounded-xl border shadow-xl p-1 z-30 ${isDark ? 'bg-[#080F2E] border-white/15' : 'bg-white border-slate-200'}`}
                >
                  {['Frame', 'Second', 'Clip Edge', 'Marker', 'Off'].map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={snapMode === mode}
                      onClick={() => {
                        onSelectSnapMode?.(mode);
                        setShowSnapMenu(false);
                      }}
                      className={`w-full min-h-[44px] text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between ${focusRing} ${isDark ? 'text-gray-200 hover:bg-white/10' : 'text-slate-800 hover:bg-slate-100'}`}
                    >
                      <span>{mode}</span>
                      {snapMode === mode && <Check className="w-3 h-3 text-arvdoul-purple-400" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Controls: Speed Slider, Reverse Toggle, Freeze Frame */}
        <div className={`lg:col-span-3 flex flex-col space-y-2 p-2.5 rounded-2xl border ${isDark ? 'bg-black/30 border-white/5 text-gray-300' : 'bg-slate-100/80 border-slate-200 text-slate-700'}`}>
          {/* Speed Slider */}
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="font-semibold">Speed</span>
              <span className="font-mono tabular-nums text-arvdoul-purple-400 font-bold">{speed.toFixed(2)}x</span>
            </div>
            <input
              aria-label="Speed"
              type="range"
              min="0.25"
              max="4.0"
              step="0.05"
              value={speed}
              onChange={(e) => onSpeedChange?.(parseFloat(e.target.value))}
              className={`w-full h-2 rounded-lg appearance-none cursor-pointer accent-arvdoul-purple-500 ${focusRing} ${isDark ? 'bg-white/20' : 'bg-slate-300'}`}
            />
          </div>

          {/* Reverse Switch */}
          <div className="flex items-center justify-between text-xs">
            <span>Reverse</span>
            <button
              type="button"
              onClick={onToggleReverse}
              role="switch"
              aria-checked={isReverse}
              aria-label="Reverse clip"
              className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-end rounded-lg ${focusRing}`}
            >
              <span
                className={`w-10 h-5 rounded-full transition-colors relative inline-flex items-center ${
                  isReverse ? 'bg-arvdoul-purple-600' : isDark ? 'bg-white/20' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    isReverse ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>
          </div>

          {/* Freeze Frame Switch */}
          <div className="flex items-center justify-between text-xs">
            <span>Freeze Frame</span>
            <button
              type="button"
              onClick={onToggleFreezeFrame}
              role="switch"
              aria-checked={isFreezeFrame}
              aria-label="Freeze frame"
              className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-end rounded-lg ${focusRing}`}
            >
              <span
                className={`w-10 h-5 rounded-full transition-colors relative inline-flex items-center ${
                  isFreezeFrame ? 'bg-arvdoul-purple-600' : isDark ? 'bg-white/20' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full bg-white transition-transform ${
                    isFreezeFrame ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

TrimSubPanel.propTypes = {
  selectedClip: PropTypes.object,
  activeSubAction: PropTypes.string,
  onSelectSubAction: PropTypes.func,
  startTime: PropTypes.number,
  endTime: PropTypes.number,
  duration: PropTypes.number,
  onStartTimeChange: PropTypes.func,
  onEndTimeChange: PropTypes.func,
  speed: PropTypes.number,
  onSpeedChange: PropTypes.func,
  isReverse: PropTypes.bool,
  onToggleReverse: PropTypes.func,
  isFreezeFrame: PropTypes.bool,
  onToggleFreezeFrame: PropTypes.func,
  isRippleEdit: PropTypes.bool,
  onToggleRippleEdit: PropTypes.func,
  snapMode: PropTypes.string,
  onSelectSnapMode: PropTypes.func,
};
