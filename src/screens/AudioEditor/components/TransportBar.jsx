// src/screens/AudioEditor/components/TransportBar.jsx
//
// Transport controls. Every readout is measured: the LUFS/peak meter polls the
// engine's analyser and the spectrum bars read real frequency bins.

import { useState, useEffect, useRef } from "react";
import { Play, Pause, Square, SkipBack, Repeat, Clock, Minus, Plus } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { audioStudioEngine } from '../audioEngine';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';

export default function TransportBar({
  currentTime,
  totalDuration = 0,
  isPlaying,
  canPlay = false,
  onPlayPause,
  onStop,
  onSeek,
  tempo = 128,
  setTempo,
  isLooping = false,
  setIsLooping,
  isMetronome = false,
  setIsMetronome,
  isDark = true,
}) {
  const [meter, setMeter] = useState({ peakDb: -Infinity, momentaryLufs: null });
  const [spectrum, setSpectrum] = useState([]);
  const rafRef = useRef(null);

  useEffect(() => {
    if (!isPlaying) {
      setMeter({ peakDb: -Infinity, momentaryLufs: null });
      return undefined;
    }
    const interval = setInterval(() => setMeter(audioStudioEngine.getMeter()), 100);

    const draw = () => {
      const data = audioStudioEngine.getSpectrumData();
      const bars = [];
      for (let i = 0; i < 8; i += 1) {
        // Log-spaced so the low end is not crushed into the first bar.
        const bin = Math.floor(Math.pow(data.length / 8, i / 8)) - 1;
        bars.push(data[Math.max(0, bin)] || 0);
      }
      setSpectrum(bars);
      rafRef.current = requestAnimationFrame(draw);
    };
    rafRef.current = requestAnimationFrame(draw);

    return () => {
      clearInterval(interval);
      cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying]);

  const formatLEDTime = (sec) => {
    const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const ms = Math.floor((safe % 1) * 1000);
    return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}.${ms < 100 ? (ms < 10 ? '00' : '0') : ''}${ms}`;
  };

  const peakLabel = Number.isFinite(meter.peakDb) ? `${meter.peakDb.toFixed(1)}` : '—';
  const lufsLabel = meter.momentaryLufs === null ? '—' : meter.momentaryLufs.toFixed(1);

  const nudgeTempo = (delta) => {
    setTempo?.(Math.max(30, Math.min(300, Number(tempo || 120) + delta)));
  };

  return (
    <div className={cn(
      "rounded-2xl border p-3 flex flex-wrap items-center justify-between gap-3 sm:gap-4 transition-colors",
      isDark ? "bg-arv-canvas-elevated border-white/10" : "bg-white border-arv-line shadow-sm"
    )}>
      <div className={cn(
        "px-3.5 py-2 min-h-[44px] rounded-xl border flex items-center gap-2 font-mono tabular-nums select-none",
        isDark ? "bg-arv-canvas border-white/10" : "bg-[var(--arv-bg-dark)] border-arv-line text-onmedia"
      )}>
        <span className="text-[var(--arv-success)] text-base sm:text-lg font-black tracking-wider">
          {formatLEDTime(currentTime)}
        </span>
        <span className="text-arv-ink-secondary text-xs">/</span>
        <span className="text-arv-ink-muted text-xs font-semibold">
          {formatLEDTime(totalDuration)}
        </span>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={() => onSeek?.(0)}
          aria-label="Return to Zero"
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Return to Zero"
        >
          <SkipBack className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onPlayPause}
          disabled={!canPlay}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="w-12 h-12 rounded-full flex items-center justify-center text-onmedia shadow-md hover:brightness-105 active:scale-95 transition-all cursor-pointer disabled:opacity-40 disabled:hover:brightness-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          style={{ background: BRAND_GRADIENT }}
          title={!canPlay ? 'Load audio to enable playback' : isPlaying ? 'Pause (Space)' : 'Play (Space)'}
        >
          {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current ml-0.5" />}
        </button>

        <button
          type="button"
          onClick={onStop}
          aria-label="Stop"
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Stop"
        >
          <Square className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setIsLooping?.(!isLooping)}
          aria-label="Toggle Loop"
          aria-pressed={isLooping}
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isLooping
              ? isDark
                ? "bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] border-arvdoul-purple/40"
                : "bg-arvdoul-purple/10 text-[var(--arv-brand-violet)] border-arvdoul-purple/30"
              : isDark
              ? "border-transparent text-arv-ink-muted hover:text-onmedia hover:bg-white/5"
              : "border-transparent text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Toggle Loop"
        >
          <Repeat className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setIsMetronome?.(!isMetronome)}
          aria-label="Toggle Metronome"
          aria-pressed={isMetronome}
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl transition cursor-pointer border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isMetronome
              ? isDark
                ? "bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]"
                : "bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)] border-[var(--arv-success)]"
              : isDark
              ? "border-transparent text-arv-ink-muted hover:text-onmedia hover:bg-white/5"
              : "border-transparent text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Toggle Metronome"
        >
          <Clock className="w-4 h-4" />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 select-none">
        <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
          <div className={cn(
            "min-h-[44px] px-1.5 rounded-xl border flex items-center gap-1",
            isDark ? "bg-white/5 border-white/10" : "bg-arv-surface-inset border-arv-line"
          )}>
            <button
              type="button"
              onClick={() => nudgeTempo(-1)}
              aria-label="Decrease tempo"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className={cn("font-sans text-[11px] font-medium", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>BPM</span>
            <input
              type="number"
              min={30}
              max={300}
              value={tempo}
              onChange={(e) => setTempo?.(Math.max(30, Math.min(300, Number(e.target.value) || 120)))}
              className={cn(
                "w-11 text-center bg-transparent font-bold outline-none tabular-nums focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded",
                isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]"
              )}
              aria-label="Tempo in beats per minute"
            />
            <button
              type="button"
              onClick={() => nudgeTempo(1)}
              aria-label="Increase tempo"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className={cn(
            "min-h-[44px] px-3 rounded-xl border flex items-center",
            isDark ? "bg-white/5 border-white/10 text-arv-ink-muted" : "bg-arv-surface-inset border-arv-line text-arv-ink"
          )}>
            <span className="font-bold">4/4</span>
          </div>
        </div>

        <div className="flex items-end gap-0.5 h-11 px-2.5 py-2 rounded-xl bg-black/40 border border-white/10" aria-hidden="true">
          {(spectrum.length ? spectrum : new Array(8).fill(0)).map((value, i) => (
            <div
              key={i}
              className="w-1 rounded-full bg-gradient-to-t from-arvdoul-blue to-arvdoul-glow-magenta transition-all duration-75"
              style={{ height: `${Math.max(3, (value / 255) * 24)}px` }}
            />
          ))}
        </div>

        <div className={cn(
          "min-h-[44px] px-3 rounded-xl border text-xs font-mono tabular-nums font-bold flex items-center gap-1.5",
          isDark ? "bg-white/5 border-white/10 text-[var(--arv-success)]" : "bg-arv-surface-inset border-arv-line text-[var(--arv-success)]"
        )}>
          <span className={cn("text-[10px] font-sans", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>LUFS</span>
          <span>{lufsLabel}</span>
          <span className={cn("text-[10px] font-sans ml-1", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>Peak</span>
          <span>{peakLabel}</span>
        </div>
      </div>

      <div className="w-full pt-1">
        <input
          type="range"
          min={0}
          max={Math.max(0.01, totalDuration)}
          step={0.01}
          value={Math.min(currentTime, Math.max(0.01, totalDuration))}
          onChange={(e) => onSeek?.(Number(e.target.value))}
          disabled={!canPlay}
          aria-label="Timeline position"
          aria-valuetext={`${formatLEDTime(currentTime)} of ${formatLEDTime(totalDuration)}`}
          className="w-full h-2 accent-arvdoul-purple rounded-lg cursor-pointer disabled:opacity-40"
        />
      </div>
    </div>
  );
}
