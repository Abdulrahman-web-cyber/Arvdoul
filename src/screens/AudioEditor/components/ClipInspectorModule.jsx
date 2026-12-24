// src/screens/AudioEditor/components/ClipInspectorModule.jsx
//
// Inspector for the selected clip. Shows the clip's real timing (from its start
// and duration) and its real peak level (measured from the decoded buffer).
// With no clip selected it shows an explicit empty state rather than invented
// timings and levels.

import { useEffect, useRef, useState } from "react";
import { RotateCcw, Activity, Radio } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { audioStudioEngine } from '../audioEngine';
import { tokens } from '../../../design-system/tokens.js';

function formatClock(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const safe = Math.max(0, seconds);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

/** Peak dBFS of a decoded AudioBuffer. */
function peakDbOf(buffer) {
  if (!buffer || typeof buffer.getChannelData !== 'function') return null;
  const data = buffer.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < data.length; i += 1) {
    const abs = Math.abs(data[i]);
    if (abs > peak) peak = abs;
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}

export default function ClipInspectorModule({
  selectedClip,
  isDark = true,
  isPlaying = false,
  onUpdateClip,
}) {
  const [isReversed, setIsReversed] = useState(false);
  const [clipVolume, setClipVolume] = useState(0);
  const [clipPan, setClipPan] = useState(0);
  const [visualizerMode, setVisualizerMode] = useState('Spectrum');
  const [peakDb, setPeakDb] = useState(null);

  const canvasRef = useRef(null);

  // A new selection resets the inspector to that clip's own values.
  useEffect(() => {
    if (!selectedClip) return;
    setClipVolume(selectedClip.volume ?? 0);
    setClipPan(selectedClip.pan ?? 0);
    setIsReversed(Boolean(selectedClip.reversed));
    setPeakDb(peakDbOf(selectedClip.buffer));
  }, [selectedClip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live spectrum / spectrogram from the engine's analyser.
  useEffect(() => {
    let animationId;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const history = [];

    const render = () => {
      const width = canvas.width;
      const height = canvas.height;
      const freqData = audioStudioEngine.getSpectrumData();
      const barCount = 28;
      const barWidth = width / barCount - 2;

      if (visualizerMode === 'Spectrogram') {
        history.unshift(Uint8Array.from(freqData.subarray(0, barCount * 2)));
        if (history.length > height) history.pop();
        ctx.clearRect(0, 0, width, height);
        history.forEach((row, y) => {
          for (let i = 0; i < barCount; i += 1) {
            const value = row[i * 2] || 0;
            ctx.fillStyle = `hsl(${260 - (value / 255) * 200}, 90%, ${10 + (value / 255) * 45}%)`;
            ctx.fillRect(i * (barWidth + 2), y, barWidth + 1, 1);
          }
        });
      } else {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < barCount; i += 1) {
          const value = isPlaying ? (freqData[i * 2] || 0) : 0;
          const barHeight = (value / 255) * (height - 10);
          const grad = ctx.createLinearGradient(0, height, 0, 0);
          grad.addColorStop(0, tokens.color.brand.blue);
          grad.addColorStop(0.6, tokens.color.brand.violet);
          grad.addColorStop(1, tokens.color.brand.pink);
          ctx.fillStyle = grad;
          ctx.fillRect(i * (barWidth + 2), height - barHeight, barWidth, barHeight);
        }
      }
      animationId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animationId);
  }, [isPlaying, visualizerMode]);

  const commitVolume = (value) => {
    setClipVolume(value);
    onUpdateClip?.({ volume: value });
  };

  const commitPan = (value) => {
    setClipPan(value);
    onUpdateClip?.({ pan: value });
  };

  const toggleReverse = () => {
    const next = !isReversed;
    setIsReversed(next);
    onUpdateClip?.({ reversed: next });
  };

  const start = selectedClip?.start ?? null;
  const end = selectedClip ? selectedClip.start + selectedClip.duration : null;

  return (
    <div className={cn(
      "rounded-2xl border p-4 transition-colors",
      isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/10" : "bg-white border-arv-line shadow-sm"
    )}>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b pb-2 border-inherit">
            <span className="text-xs font-bold uppercase tracking-wider text-arv-ink-muted">
              {selectedClip ? 'Selected Clip' : 'No Clip Selected'}
            </span>
            <button
              type="button"
              onClick={toggleReverse}
              disabled={!selectedClip}
              aria-pressed={isReversed}
              className={cn(
                "min-h-[44px] flex items-center gap-1.5 text-xs font-semibold px-3 rounded-xl border transition cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                isReversed
                  ? "bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] border-arvdoul-purple/40"
                  : isDark ? "border-white/10 text-arv-ink-muted hover:bg-white/5" : "border-arv-line text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]"
              )}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Reverse</span>
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
            <div className={cn("p-2 rounded-lg border", isDark ? "bg-white/5 border-white/5" : "bg-arv-canvas-elevated border-arv-line")}>
              <span className="text-[10px] text-arv-ink-muted block">Start</span>
              <span className="font-mono font-bold">{start === null ? '—' : formatClock(start)}</span>
            </div>
            <div className={cn("p-2 rounded-lg border", isDark ? "bg-white/5 border-white/5" : "bg-arv-canvas-elevated border-arv-line")}>
              <span className="text-[10px] text-arv-ink-muted block">End</span>
              <span className="font-mono font-bold">{end === null ? '—' : formatClock(end)}</span>
            </div>
            <div className={cn("p-2 rounded-lg border", isDark ? "bg-white/5 border-white/5" : "bg-arv-canvas-elevated border-arv-line")}>
              <span className="text-[10px] text-arv-ink-muted block">Length</span>
              <span className="font-mono font-bold text-[var(--arv-brand-violet)]">
                {selectedClip ? formatClock(selectedClip.duration) : '—'}
              </span>
            </div>
          </div>

          <div className="space-y-2 text-xs tabular-nums">
            <div className="flex items-center justify-between">
              <span className="text-arv-ink-muted">Clip peak</span>
              <span className="font-mono font-bold">
                {peakDb === null ? '—' : `${peakDb.toFixed(1)} dBFS`}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-arv-ink-muted">Volume</span>
              <span className="font-mono font-bold">{clipVolume} dB</span>
            </div>
            <input
              aria-label="Volume"
              type="range"
              min="-24"
              max="6"
              step="0.1"
              value={clipVolume}
              disabled={!selectedClip}
              onChange={(e) => commitVolume(Number(e.target.value))}
              className="w-full accent-arvdoul-purple h-1.5 bg-[var(--arv-bg-dark-glass)] rounded-lg cursor-pointer disabled:opacity-40"
            />

            <div className="flex items-center justify-between">
              <span className="text-arv-ink-muted">Pan</span>
              <span className="font-mono font-bold">
                {clipPan === 0 ? 'Center' : clipPan > 0 ? `R ${clipPan}` : `L ${Math.abs(clipPan)}`}
              </span>
            </div>
            <input
              aria-label="Pan"
              type="range"
              min="-50"
              max="50"
              step="1"
              value={clipPan}
              disabled={!selectedClip}
              onChange={(e) => commitPan(Number(e.target.value))}
              className="w-full accent-arvdoul-indigo h-1.5 bg-[var(--arv-bg-dark-glass)] rounded-lg cursor-pointer disabled:opacity-40"
            />
          </div>
        </div>

        <div className="space-y-2 border-y py-4 md:border-y-0 md:border-x md:px-4 md:py-0 border-inherit">
          <div className="flex items-center justify-between pb-1">
            <span className="text-xs font-bold uppercase tracking-wider text-arv-ink-muted">Signal</span>
            <Radio className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
          </div>
          <div className="space-y-2 text-xs text-arv-ink-muted">
            <div className="flex items-center gap-2">
              <Activity className="w-3.5 h-3.5 text-[var(--arv-brand-violet)] shrink-0" aria-hidden="true" />
              <span>Live master signal, measured at the analyser.</span>
            </div>
            <p className="text-[11px] leading-relaxed">
              Effects are applied from the EQ module. Per-clip dynamics are not
              processed yet, so none are listed here.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 pb-1">
            <span className="text-xs font-bold uppercase tracking-wider text-arv-ink-muted">Spectrum Analyzer</span>
            <div className="flex items-center gap-1 text-[11px]">
              {['Spectrum', 'Spectrogram'].map((m) => (
                <button
                  type="button"
                  key={m}
                  aria-pressed={visualizerMode === m}
                  onClick={() => setVisualizerMode(m)}
                  className={cn(
                    "min-h-[44px] px-3 rounded-xl font-semibold cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    visualizerMode === m
                      ? "bg-arvdoul-gradient text-onmedia"
                      : isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                  )}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <div className={cn(
            "w-full h-32 rounded-xl overflow-hidden border relative flex items-end p-2",
            isDark ? "bg-arv-surface-raised border-white/10" : "bg-[var(--arv-bg-dark)] border-arv-line"
          )}>
            <canvas ref={canvasRef} width={280} height={120} className="w-full h-full" />
            <div className="absolute top-1.5 right-2 text-[9px] font-mono tabular-nums text-[var(--arv-brand-violet)]">
              20Hz — 20kHz
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
