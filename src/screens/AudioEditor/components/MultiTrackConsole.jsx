// src/screens/AudioEditor/components/MultiTrackConsole.jsx
//
// Timeline and mixer. The project starts with no tracks: a track appears when
// the user adds one or when a real source is loaded. Clips are drawn from their
// own sample peaks, and a clip with no decoded audio says so instead of drawing
// an invented waveform.

import { useState, useRef, useEffect } from "react";
import {
  Mic, Lock, Unlock, Plus, Music, Radio, Trash2,
  ZoomIn, ZoomOut, Maximize2, Sparkles,
  Guitar, Disc, Headphones
} from 'lucide-react';
import { cn } from '../../../lib/utils';

const TRACK_COLORS = ['#00C4FF', '#10B981', '#F59E0B', '#EF4444', '#EC4899', '#6366F1'];

export const TRACK_ICON_OPTIONS = [Music, Mic, Guitar, Disc, Headphones, Radio, Sparkles];

/** Down-samples decoded channel data into per-pixel min/max peaks for drawing. */
export function computePeaks(buffer, buckets = 48) {
  if (!buffer || typeof buffer.getChannelData !== 'function') return null;
  const data = buffer.getChannelData(0);
  if (!data.length) return null;
  const size = Math.max(1, Math.floor(data.length / buckets));
  const peaks = [];
  for (let b = 0; b < buckets; b += 1) {
    let min = 1;
    let max = -1;
    const start = b * size;
    const end = Math.min(start + size, data.length);
    for (let i = start; i < end; i += 1) {
      const v = data[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    peaks.push({ min, max });
  }
  return peaks;
}

export default function MultiTrackConsole({
  tracks = [],
  setTracks,
  currentTime,
  setCurrentTime,
  onSeekCommit,
  totalDuration = 0,
  isDark = true,
  onSelectClip,
  selectedClipId,
}) {
  const [zoom, setZoom] = useState(1.0);
  const [snapMode, setSnapMode] = useState('Bar');
  const timelineRef = useRef(null);
  const isDraggingPlayheadRef = useRef(false);
  const lastSeekTimeRef = useRef(0);

  const duration = totalDuration > 0 ? totalDuration : 60;
  const rulerTicks = [];
  for (let t = 0; t <= duration; t += Math.max(5, duration / 8)) rulerTicks.push(Math.round(t));

  const formatSeconds = (sec) => {
    const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const ms = Math.floor((safe % 1) * 1000);
    return `${m}:${s < 10 ? '0' : ''}${s}.${ms < 100 ? (ms < 10 ? '00' : '0') : ''}${ms}`;
  };

  const handleSeek = (clientX) => {
    const el = timelineRef.current;
    if (!el || totalDuration <= 0) return;
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const time = (x / rect.width) * totalDuration;
    lastSeekTimeRef.current = time;
    setCurrentTime(time);
  };

  const handleTimelinePointerDown = (e) => {
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('[data-clip="true"]')) {
      return;
    }
    isDraggingPlayheadRef.current = true;
    handleSeek(e.clientX);
  };

  useEffect(() => {
    const handlePointerMove = (e) => {
      if (!isDraggingPlayheadRef.current) return;
      handleSeek(e.clientX);
    };
    const handlePointerUp = () => {
      if (isDraggingPlayheadRef.current) {
        isDraggingPlayheadRef.current = false;
        onSeekCommit?.(lastSeekTimeRef.current);
      }
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalDuration, onSeekCommit]);

  const toggleField = (trackId, field) => {
    setTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, [field]: !t[field] } : t)));
  };

  const updateTrackVolume = (trackId, vol) => {
    setTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, volume: Number(vol) } : t)));
  };

  const updateTrackPan = (trackId, pan) => {
    setTracks((prev) => prev.map((t) => (t.id === trackId ? { ...t, pan: Number(pan) } : t)));
  };

  const addTrack = () => {
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `track_${crypto.randomUUID()}`
      : `track_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setTracks((prev) => [
      ...prev,
      {
        id,
        name: `Track ${prev.length + 1}`,
        color: TRACK_COLORS[prev.length % TRACK_COLORS.length],
        volume: 0,
        pan: 0,
        muted: false,
        solo: false,
        locked: false,
        clips: [],
      },
    ]);
  };

  const removeTrack = (trackId) => {
    setTracks((prev) => prev.filter((t) => t.id !== trackId));
  };

  return (
    <div className={cn(
      "rounded-2xl border overflow-hidden transition-colors",
      isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-white/10" : "bg-white border-arv-line shadow-sm"
    )}>
      <div className={cn(
        "flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b text-xs",
        isDark ? "bg-white/5 border-white/10" : "bg-arv-canvas-elevated border-arv-line"
      )}>
        <div className="flex items-center gap-2">
          <label htmlFor="audio-snap-select" className="text-arv-ink-muted font-medium">Snap:</label>
          <select
            id="audio-snap-select"
            aria-label="Snap:"
            value={snapMode}
            onChange={(e) => setSnapMode(e.target.value)}
            className={cn(
              "min-h-[44px] rounded-xl px-3 border text-xs font-semibold outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "bg-arv-surface-raised border-white/10 text-onmedia" : "bg-white border-arv-line text-arv-ink"
            )}
          >
            <option value="Bar">Bar</option>
            <option value="Beat">Beat</option>
            <option value="1/16">1/16</option>
            <option value="1/32">1/32</option>
            <option value="Off">Snap Off</option>
          </select>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(1))))}
            aria-label="Zoom out"
            className={cn(
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "hover:bg-white/10 text-arv-ink-muted hover:text-onmedia" : "hover:bg-[var(--arv-surface-pressed)] text-arv-ink-secondary hover:text-arv-ink"
            )}
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className={cn("font-mono tabular-nums text-xs font-bold min-w-[44px] text-center", isDark ? "text-[var(--arv-brand-violet)]" : "text-[var(--arv-brand-violet)]")}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.2).toFixed(1))))}
            aria-label="Zoom in"
            className={cn(
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "hover:bg-white/10 text-arv-ink-muted hover:text-onmedia" : "hover:bg-[var(--arv-surface-pressed)] text-arv-ink-secondary hover:text-arv-ink"
            )}
            title="Zoom In"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1.0)}
            aria-label="Fit to window"
            className={cn(
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "hover:bg-white/10 text-arv-ink-muted hover:text-onmedia" : "hover:bg-[var(--arv-surface-pressed)] text-arv-ink-secondary hover:text-arv-ink"
            )}
            title="Fit to Window"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex w-full overflow-hidden">
        <div className={cn(
          "w-52 sm:w-64 flex-shrink-0 border-r border-inherit",
          isDark ? "bg-arv-canvas-elevated" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_70%,transparent)]"
        )}>
          <div className="flex items-center justify-between px-3 border-b border-inherit h-12">
            <span className="text-xs font-bold uppercase tracking-wider text-arv-ink-muted">Tracks</span>
            <button
              type="button"
              onClick={addTrack}
              aria-label="Add New Track"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-arvdoul-gradient text-onmedia cursor-pointer hover:brightness-110 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              title="Add New Track"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {tracks.length === 0 && (
            <div className="p-4 text-xs text-arv-ink-secondary">
              No tracks yet. Add a track, or import audio.
            </div>
          )}

          <div className="divide-y divide-inherit">
            {tracks.map((t) => {
              const Icon = t.icon || Music;
              return (
                <div key={t.id} className="p-2.5 h-36 flex flex-col justify-between select-none">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: t.color }} />
                    <Icon className="w-3.5 h-3.5 text-arv-ink-muted flex-shrink-0" aria-hidden="true" />
                    <span className={cn("text-xs font-bold truncate", isDark ? "text-onmedia" : "text-arv-ink")}>{t.name}</span>
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => toggleField(t.id, 'muted')}
                      aria-label={`Mute ${t.name}`}
                      aria-pressed={t.muted}
                      className={cn(
                        "min-w-[44px] min-h-[44px] rounded-lg text-[11px] font-bold flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        t.muted
                          ? "bg-[var(--arv-error)] text-onmedia"
                          : isDark
                          ? "bg-white/5 text-arv-ink-muted hover:bg-white/10"
                          : "bg-arv-surface-secondary text-arv-ink hover:bg-arv-surface-secondary"
                      )}
                      title="Mute Track"
                    >
                      M
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleField(t.id, 'solo')}
                      aria-label={`Solo ${t.name}`}
                      aria-pressed={t.solo}
                      className={cn(
                        "min-w-[44px] min-h-[44px] rounded-lg text-[11px] font-bold flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        t.solo
                          ? "bg-[var(--arv-warning)] text-onmedia"
                          : isDark
                          ? "bg-white/5 text-arv-ink-muted hover:bg-white/10"
                          : "bg-arv-surface-secondary text-arv-ink hover:bg-arv-surface-secondary"
                      )}
                      title="Solo Track"
                    >
                      S
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleField(t.id, 'locked')}
                      aria-label={t.locked ? `Unlock ${t.name}` : `Lock ${t.name}`}
                      aria-pressed={t.locked}
                      className={cn(
                        "min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                        t.locked
                          ? "bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)]"
                          : isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                      )}
                      title="Lock Track"
                    >
                      {t.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTrack(t.id)}
                      aria-label={`Remove ${t.name}`}
                      className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center text-arv-ink-muted hover:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      title="Remove Track"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min="-24"
                        max="6"
                        step="0.5"
                        value={t.volume}
                        onChange={(e) => updateTrackVolume(t.id, e.target.value)}
                        className="w-full h-1.5 accent-arvdoul-purple bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)] rounded-lg cursor-pointer"
                        aria-label={`${t.name} volume`}
                      />
                      <span className="text-[10px] font-mono tabular-nums text-arv-ink-muted w-12 text-right">
                        {t.volume > 0 ? `+${t.volume}` : t.volume} dB
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-arv-ink-secondary w-6">Pan</span>
                      <input
                        type="range"
                        min="-50"
                        max="50"
                        step="1"
                        value={t.pan}
                        onChange={(e) => updateTrackPan(t.id, e.target.value)}
                        className="w-full h-1.5 accent-arvdoul-indigo bg-[color-mix(in_srgb,var(--arv-bg-dark-glass)_60%,transparent)] rounded-lg cursor-pointer"
                        aria-label={`${t.name} pan`}
                      />
                      <span className="text-[10px] font-mono tabular-nums text-arv-ink-muted w-8 text-right">
                        {t.pan === 0 ? 'C' : t.pan > 0 ? `R${t.pan}` : `L${Math.abs(t.pan)}`}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div
          className="flex-1 overflow-x-auto relative touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-lg"
          ref={timelineRef}
          onPointerDown={handleTimelinePointerDown}
          role="slider"
          tabIndex={0}
          aria-label="Timeline playhead"
          aria-valuemin={0}
          aria-valuemax={Math.round(totalDuration || 0)}
          aria-valuenow={Math.round(currentTime || 0)}
          aria-valuetext={`${formatSeconds(currentTime)} of ${formatSeconds(totalDuration)}`}
          onKeyDown={(e) => {
            if (!totalDuration) return;
            const step = e.shiftKey ? 10 : 1;
            let next = currentTime;
            if (e.key === 'ArrowLeft') next -= step;
            else if (e.key === 'ArrowRight') next += step;
            else if (e.key === 'Home') next = 0;
            else if (e.key === 'End') next = totalDuration;
            else return;
            e.preventDefault();
            const clamped = Math.max(0, Math.min(totalDuration, next));
            lastSeekTimeRef.current = clamped;
            setCurrentTime(clamped);
            onSeekCommit?.(clamped);
          }}
        >
          <div style={{ minWidth: `${Math.round(600 * zoom)}px` }}>
            <div className={cn(
              "h-12 border-b border-inherit flex items-end relative select-none cursor-pointer",
              isDark ? "bg-arv-canvas-elevated" : "bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)]"
            )}>
              {rulerTicks.map((tick) => (
                <div
                  key={tick}
                  className={cn("absolute bottom-0 border-l pl-1.5 pb-1.5", isDark ? "border-white/20" : "border-arv-line")}
                  style={{ left: `${(tick / duration) * 100}%` }}
                >
                  <span className={cn("text-[10px] font-mono tabular-nums", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>{formatSeconds(tick)}</span>
                </div>
              ))}

              {totalDuration > 0 && (
                <div
                  className="absolute top-0 bottom-0 z-30 pointer-events-none"
                  style={{ left: `${(currentTime / duration) * 100}%` }}
                >
                  <div className="px-2 py-0.5 rounded-full bg-arvdoul-gradient text-onmedia text-[9px] font-mono tabular-nums font-bold -translate-x-1/2 shadow-lg">
                    {formatSeconds(currentTime)}
                  </div>
                </div>
              )}
            </div>

            <div className="divide-y divide-inherit relative">
              {totalDuration > 0 && (
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-gradient-to-b from-arvdoul-glow-magenta to-arvdoul-blue z-20 pointer-events-none"
                  style={{ left: `${(currentTime / duration) * 100}%` }}
                />
              )}

              {tracks.length === 0 && (
                <div className="h-36 flex items-center justify-center text-xs text-arv-ink-secondary">
                  Timeline is empty — there is no audio in this session yet.
                </div>
              )}

              {tracks.map((t) => (
                <div
                  key={t.id}
                  className={cn(
                    "h-36 relative flex items-center overflow-hidden transition-colors",
                    isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_60%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_40%,transparent)]" : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_40%,transparent)]"
                  )}
                >
                  <div className="absolute inset-0 grid grid-cols-8 pointer-events-none opacity-10">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className={cn("border-r", isDark ? "border-white" : "border-arv-line")} />
                    ))}
                  </div>

                  {t.clips.length === 0 && (
                    <span className={cn("pl-4 text-xs", isDark ? "text-arv-ink-secondary" : "text-arv-ink-muted")}>Empty track</span>
                  )}

                  {t.clips.map((clip) => {
                    const left = `${(clip.start / duration) * 100}%`;
                    const width = `${Math.max(4, (clip.duration / duration) * 100)}%`;
                    const isSelected = selectedClipId === clip.id;
                    const peaks = clip.peaks;

                    return (
                      <div
                        key={clip.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`Select audio clip ${clip.name}`}
                        aria-pressed={isSelected}
                        data-clip="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectClip?.(clip);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectClip?.(clip);
                          }
                        }}
                        className={cn(
                          "absolute h-24 rounded-xl border p-2 flex flex-col justify-between shadow-md cursor-pointer transition-all overflow-hidden group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                          isSelected
                            ? isDark
                              ? "ring-2 ring-white scale-[1.01]"
                              : "ring-2 ring-arvdoul-purple scale-[1.01]"
                            : "hover:brightness-110"
                        )}
                        style={{ left, width, backgroundColor: `${t.color}26`, borderColor: t.color }}
                      >
                        <div className={cn(
                          "flex items-center justify-between gap-2 text-[11px] font-bold z-10",
                          isDark ? "text-onmedia" : "text-arv-ink"
                        )}>
                          <span className="truncate">{clip.name}</span>
                          <span className="text-[10px] font-mono tabular-nums opacity-80 shrink-0">{clip.duration.toFixed(1)}s</span>
                        </div>

                        {peaks ? (
                          <div className="w-full h-12 flex items-center gap-px opacity-85">
                            {peaks.map((p, idx) => {
                              const height = Math.max(2, Math.abs(p.max - p.min) * 44);
                              return (
                                <div
                                  key={idx}
                                  className="flex-1 rounded-full"
                                  style={{ height: `${height}px`, backgroundColor: t.color }}
                                />
                              );
                            })}
                          </div>
                        ) : (
                          <span className={cn("text-[10px] z-10", isDark ? "text-[color-mix(in_srgb,var(--arv-text-muted)_70%,transparent)]" : "text-arv-ink-secondary")}>
                            Waveform unavailable
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
