// src/screens/AudioEditor/components/EqualizerModule.jsx
//
// Parametric EQ. Bands are controlled state, presets come from the shared
// preset table, and the curve is computed from the same band values that are
// applied to the live BiquadFilterNodes in the audio engine. The loudness meter
// reads the engine's measured output — it is never animated with random values.

import { logIgnored } from '../../../utils/logIgnored.js';
import { useState, useRef, useEffect, useCallback } from "react";
import { Power, ChevronDown, RotateCcw } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { audioStudioEngine } from '../audioEngine';
import { EQ_PRESET_NAMES, getPresetBands, EQ_RANGES } from '../audioPresets';
import { brandHexRgba, tokens } from '../../../design-system/tokens.js';

const { minFreq, maxFreq, minGain, maxGain } = EQ_RANGES;

export default function EqualizerModule({
  isDark = true,
  isPlaying = false,
  bands,
  setBands,
  eqEnabled,
  setEqEnabled,
}) {
  const [presetName, setPresetName] = useState('Flat');
  const [showPresets, setShowPresets] = useState(false);
  const [activeBandIndex, setActiveBandIndex] = useState(2);
  const [meter, setMeter] = useState({ peakDb: -Infinity, momentaryLufs: null });

  const canvasRef = useRef(null);
  const presetsMenuRef = useRef(null);
  const isDraggingRef = useRef(false);
  const dragBandIndexRef = useRef(null);

  useEffect(() => {
    if (!showPresets) return undefined;
    const handlePointerDown = (e) => {
      if (presetsMenuRef.current && !presetsMenuRef.current.contains(e.target)) {
        setShowPresets(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setShowPresets(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showPresets]);

  useEffect(() => {
    if (!isPlaying) {
      setMeter({ peakDb: -Infinity, momentaryLufs: null });
      return undefined;
    }
    const interval = setInterval(() => setMeter(audioStudioEngine.getMeter()), 150);
    return () => clearInterval(interval);
  }, [isPlaying]);

  const freqToX = useCallback((freq, width) => {
    const minLog = Math.log10(minFreq);
    const maxLog = Math.log10(maxFreq);
    const logVal = Math.log10(Math.max(minFreq, Math.min(maxFreq, freq)));
    return ((logVal - minLog) / (maxLog - minLog)) * width;
  }, []);

  const gainToY = useCallback((gain, height) => {
    const normalized = (gain - minGain) / (maxGain - minGain);
    return height - normalized * height;
  }, []);

  const xToFreq = useCallback((x, width) => {
    const minLog = Math.log10(minFreq);
    const maxLog = Math.log10(maxFreq);
    const logVal = minLog + (x / width) * (maxLog - minLog);
    return Math.round(Math.pow(10, logVal));
  }, []);

  const yToGain = useCallback((y, height) => {
    const normalized = (height - y) / height;
    return Math.round((minGain + normalized * (maxGain - minGain)) * 10) / 10;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const width = canvas.width;
    const height = canvas.height;

    ctx.clearRect(0, 0, width, height);

    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)';
    ctx.lineWidth = 1;

    const freqMarkers = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
    ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.35)' : 'rgba(255, 255, 255, 0.45)';
    ctx.font = '9px monospace';

    freqMarkers.forEach((f) => {
      const x = freqToX(f, width);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x + 2, height - 6);
    });

    [12, 6, 0, -6, -12].forEach((g) => {
      const y = gainToY(g, height);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
      ctx.fillText(`${g > 0 ? '+' : ''}${g} dB`, 6, y - 3);
    });

    if (!eqEnabled) return;

    // Gradient fill under the curve.
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, brandHexRgba(tokens.color.brand.violet, 0.25));
    gradient.addColorStop(0.5, brandHexRgba(tokens.color.brand.indigo, 0.12));
    gradient.addColorStop(1, brandHexRgba(tokens.color.brand.blue, 0));

    ctx.beginPath();
    ctx.moveTo(0, gainToY(0, height));
    for (let i = 0; i < width; i += 3) {
      const f = xToFreq(i, width);
      let totalGain = 0;
      bands.forEach((b) => {
        if (b.type === 'Bell') {
          const octDiff = Math.log2(f / b.freq);
          totalGain += b.gain * Math.exp(-Math.pow(octDiff * b.q, 2));
        } else if (b.type === 'HPF') {
          if (f < b.freq) totalGain += Math.max(-24, (f / b.freq - 1) * 18);
        } else if (b.type === 'LPF') {
          if (f > b.freq) totalGain += Math.max(-24, (1 - f / b.freq) * 18);
        }
      });
      const y = gainToY(totalGain, height);
      if (i === 0) ctx.moveTo(i, y);
      else ctx.lineTo(i, y);
    }
    ctx.strokeStyle = tokens.color.brand.violet;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    bands.forEach((b, idx) => {
      const x = freqToX(b.freq, width);
      const y = gainToY(b.gain, height);
      const isSelected = idx === activeBandIndex;

      ctx.beginPath();
      ctx.arc(x, y, isSelected ? 12 : 9, 0, Math.PI * 2);
      ctx.fillStyle = b.color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#FFFFFF';
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(b.id), x, y);
    });
  }, [bands, eqEnabled, activeBandIndex, isDark, freqToX, gainToY, xToFreq]);

  const handleCanvasPointerDown = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((e.clientY - rect.top) / rect.height) * canvas.height;

    let nearestIdx = -1;
    let minDist = 28;
    bands.forEach((b, idx) => {
      const dist = Math.hypot(x - freqToX(b.freq, canvas.width), y - gainToY(b.gain, canvas.height));
      if (dist < minDist) {
        minDist = dist;
        nearestIdx = idx;
      }
    });

    if (nearestIdx !== -1) {
      isDraggingRef.current = true;
      dragBandIndexRef.current = nearestIdx;
      setActiveBandIndex(nearestIdx);
      try { canvas.setPointerCapture(e.pointerId); } catch (error) { logIgnored('src/screens/AudioEditor/components/EqualizerModule.jsx:194')(error); /* ignore */ }
    }
  };

  const handleCanvasPointerMove = (e) => {
    if (!isDraggingRef.current || dragBandIndexRef.current === null) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(canvas.width, ((e.clientX - rect.left) / rect.width) * canvas.width));
    const y = Math.max(0, Math.min(canvas.height, ((e.clientY - rect.top) / rect.height) * canvas.height));

    const newFreq = xToFreq(x, canvas.width);
    const newGain = yToGain(y, canvas.height);

    setBands((prev) =>
      prev.map((b, i) => {
        if (i !== dragBandIndexRef.current) return b;
        return {
          ...b,
          freq: b.type === 'HPF' ? Math.min(300, Math.max(minFreq, newFreq)) : b.type === 'LPF' ? Math.max(8000, Math.min(maxFreq, newFreq)) : newFreq,
          gain: b.type === 'HPF' || b.type === 'LPF' ? 0 : Math.max(-12, Math.min(12, newGain)),
        };
      })
    );
  };

  const handleCanvasPointerUp = (e) => {
    const canvas = canvasRef.current;
    if (canvas && e?.pointerId !== undefined) {
      try {
        if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      } catch (error) { logIgnored('src/screens/AudioEditor/components/EqualizerModule.jsx:226')(error); /* ignore */ }
    }
    isDraggingRef.current = false;
    dragBandIndexRef.current = null;
  };

  const applyPreset = (name) => {
    setPresetName(name);
    setBands(getPresetBands(name));
    setShowPresets(false);
  };

  const updateActiveBand = (patch) => {
    setPresetName('Custom');
    setBands((prev) => prev.map((b, idx) => (idx === activeBandIndex ? { ...b, ...patch } : b)));
  };

  const resetActiveBand = () => {
    setPresetName('Custom');
    const flat = getPresetBands('Flat');
    const target = flat[activeBandIndex];
    if (!target) return;
    updateActiveBand({ freq: target.freq, gain: target.gain, q: target.q });
  };

  const activeBand = bands[activeBandIndex] || bands[0];
  const activeMinFreq = activeBand?.type === 'LPF' ? 8000 : minFreq;
  const activeMaxFreq = activeBand?.type === 'HPF' ? 300 : maxFreq;

  const lufsLabel = meter.momentaryLufs === null ? '—' : meter.momentaryLufs.toFixed(1);
  const peakLabel = Number.isFinite(meter.peakDb) ? meter.peakDb.toFixed(1) : '—';
  const meterPercent = meter.momentaryLufs === null
    ? 0
    : Math.min(100, Math.max(0, (meter.momentaryLufs + 30) * 4));

  return (
    <div className={cn(
      "rounded-2xl border p-4 transition-colors",
      isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] border-white/10" : "bg-white border-arv-line shadow-sm"
    )}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 mb-4 border-inherit">
        <div className="text-xs font-bold uppercase tracking-wider text-arv-ink-muted">
          Parametric EQ · <span className="tabular-nums">{bands.length} bands</span>
        </div>

        <div className="flex items-center gap-2 relative" ref={presetsMenuRef}>
          <button
            type="button"
            onClick={() => setShowPresets((s) => !s)}
            aria-expanded={showPresets}
            aria-haspopup="menu"
            className={cn(
              "min-h-[44px] flex items-center gap-1.5 px-3.5 rounded-xl border text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "bg-white/5 border-white/10 text-arv-ink-muted hover:bg-white/10" : "bg-arv-canvas-elevated border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
            )}
          >
            <span>Preset: {presetName}</span>
            <ChevronDown className={cn("w-3.5 h-3.5 opacity-60 transition-transform", showPresets && "rotate-180")} aria-hidden="true" />
          </button>

          {showPresets && (
            <div
              role="menu"
              aria-label="EQ presets"
              className={cn(
                "absolute right-12 top-full mt-1.5 w-48 rounded-xl border p-1.5 shadow-2xl z-40",
                isDark ? "bg-arv-surface-raised border-white/15 text-onmedia" : "bg-white border-arv-line text-arv-ink"
              )}
            >
              {EQ_PRESET_NAMES.map((name) => (
                <button
                  type="button"
                  role="menuitem"
                  key={name}
                  onClick={() => applyPreset(name)}
                  className={cn(
                    "w-full min-h-[44px] text-left px-3 rounded-lg text-xs font-semibold hover:bg-arvdoul-purple/15 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    presetName === name && "text-[var(--arv-brand-violet)]"
                  )}
                >
                  {name}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => setEqEnabled(!eqEnabled)}
            aria-label="Toggle EQ Power"
            aria-pressed={eqEnabled}
            className={cn(
              "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              eqEnabled
                ? "bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_40%,transparent)]"
                : "bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_20%,transparent)] text-arv-ink-secondary border border-[color-mix(in_srgb,var(--arv-border-strong)_30%,transparent)]"
            )}
            title="Toggle EQ Power"
          >
            <Power className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="lg:col-span-3 space-y-3">
          <div className={cn(
            "relative w-full h-44 rounded-xl overflow-hidden border",
            isDark ? "bg-arv-surface-raised border-white/10" : "bg-[var(--arv-bg-dark)] border-arv-line"
          )}>
            <canvas
              ref={canvasRef}
              width={720}
              height={176}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              className="w-full h-full cursor-crosshair touch-none"
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {bands.map((b, idx) => {
              const isSel = idx === activeBandIndex;
              return (
                <button
                  type="button"
                  key={b.id}
                  aria-pressed={isSel}
                  onClick={() => setActiveBandIndex(idx)}
                  className={cn(
                    "min-h-[44px] p-2.5 rounded-xl border text-left cursor-pointer transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isSel
                      ? "ring-1 ring-arvdoul-purple border-arvdoul-purple bg-arvdoul-purple/10"
                      : isDark
                      ? "bg-white/5 border-white/10 hover:border-white/25"
                      : "bg-arv-canvas-elevated border-arv-line hover:border-arv-line"
                  )}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded text-onmedia tabular-nums" style={{ backgroundColor: b.color }}>
                      {b.id}
                    </span>
                    <span className="text-[10px] font-semibold text-arv-ink-muted">{b.type}</span>
                  </div>
                  <div className="text-xs font-bold truncate tabular-nums">
                    {b.freq >= 1000 ? `${(b.freq / 1000).toFixed(1)} kHz` : `${b.freq} Hz`}
                  </div>
                  <div className={cn(
                    "text-[11px] font-medium mt-0.5 tabular-nums",
                    b.gain > 0 ? "text-[var(--arv-success)]" : b.gain < 0 ? "text-[var(--arv-warning)]" : "text-arv-ink-muted"
                  )}>
                    {b.gain > 0 ? `+${b.gain}` : b.gain} dB
                  </div>
                </button>
              );
            })}
          </div>

          {activeBand && (
            <div className={cn(
              "rounded-xl border p-3 flex flex-wrap items-center gap-4",
              isDark ? "bg-white/[0.03] border-white/10" : "bg-arv-canvas-elevated border-arv-line"
            )}>
              <div className="flex-1 min-w-[140px]">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-arv-ink-muted font-medium">Band {activeBand.id} Frequency</span>
                  <span className="font-mono tabular-nums font-bold">
                    {activeBand.freq >= 1000 ? `${(activeBand.freq / 1000).toFixed(2)} kHz` : `${activeBand.freq} Hz`}
                  </span>
                </div>
                <input
                  type="range"
                  aria-label={`Band ${activeBand.id} Frequency`}
                  min={activeMinFreq}
                  max={activeMaxFreq}
                  step={activeBand.freq >= 1000 ? 50 : 5}
                  value={activeBand.freq}
                  disabled={!eqEnabled}
                  onChange={(e) => updateActiveBand({ freq: Number(e.target.value) })}
                  className="w-full h-1.5 accent-arvdoul-purple cursor-pointer disabled:opacity-40"
                />
              </div>

              {activeBand.type === 'Bell' && (
                <>
                  <div className="flex-1 min-w-[130px]">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-arv-ink-muted font-medium">Gain</span>
                      <span className="font-mono tabular-nums font-bold">
                        {activeBand.gain > 0 ? `+${activeBand.gain}` : activeBand.gain} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label={`Band ${activeBand.id} Gain`}
                      min={minGain}
                      max={maxGain}
                      step={0.5}
                      value={activeBand.gain}
                      disabled={!eqEnabled}
                      onChange={(e) => updateActiveBand({ gain: Number(e.target.value) })}
                      className="w-full h-1.5 accent-arvdoul-purple cursor-pointer disabled:opacity-40"
                    />
                  </div>

                  <div className="flex-1 min-w-[110px]">
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-arv-ink-muted font-medium">Q Width</span>
                      <span className="font-mono tabular-nums font-bold">{Number(activeBand.q ?? 1).toFixed(1)}</span>
                    </div>
                    <input
                      type="range"
                      aria-label={`Band ${activeBand.id} Q Width`}
                      min={0.3}
                      max={6}
                      step={0.1}
                      value={activeBand.q ?? 1}
                      disabled={!eqEnabled}
                      onChange={(e) => updateActiveBand({ q: Number(e.target.value) })}
                      className="w-full h-1.5 accent-arvdoul-indigo cursor-pointer disabled:opacity-40"
                    />
                  </div>
                </>
              )}

              <button
                type="button"
                onClick={resetActiveBand}
                disabled={!eqEnabled}
                aria-label={`Reset Band ${activeBand.id}`}
                className={cn(
                  "min-h-[44px] px-3 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                  isDark ? "border-white/10 hover:bg-white/10 text-arv-ink-muted" : "border-arv-line hover:bg-[var(--arv-surface-pressed)] text-arv-ink"
                )}
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset</span>
              </button>
            </div>
          )}
        </div>

        <div className={cn(
          "p-4 rounded-xl border flex flex-col justify-between",
          isDark ? "bg-white/5 border-white/10" : "bg-arv-canvas-elevated border-arv-line"
        )}>
          <div>
            <div className="text-xs font-bold tracking-wider uppercase mb-1 text-arv-ink-secondary">Master Loudness</div>
            <div className={cn("flex items-center justify-between text-xs mb-3 tabular-nums", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
              <span>True Peak: <strong className={isDark ? "text-onmedia" : "text-arv-ink"}>{peakLabel} dB</strong></span>
            </div>

            <div className="flex items-end justify-center gap-4 h-32 py-2">
              {/* One meter: an AnalyserNode downmixes to mono, so showing two
                  identical L/R bars would imply a separation we do not measure. */}
              <div className="flex flex-col items-center gap-1">
                <div className="w-6 h-24 rounded-full bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_40%,transparent)] overflow-hidden relative flex flex-col justify-end p-0.5">
                  <div
                    className="w-full rounded-full transition-all duration-100 bg-gradient-to-t from-[var(--arv-success)] via-[var(--arv-warning)] to-[var(--arv-error)]"
                    style={{ height: `${Math.max(2, meterPercent)}%` }}
                  />
                </div>
                <span className={cn("text-[10px] font-mono", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>Master</span>
                <span className={cn("text-[10px] font-mono tabular-nums font-bold", isDark ? "text-onmedia" : "text-arv-ink")}>{lufsLabel}</span>
              </div>
            </div>
          </div>

          <div className={cn("pt-2 border-t text-center", isDark ? "border-white/10" : "border-arv-line")}>
            <span className={cn("text-[11px] font-semibold tabular-nums", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]")}>Target: -14 LUFS</span>
          </div>
        </div>
      </div>
    </div>
  );
}
