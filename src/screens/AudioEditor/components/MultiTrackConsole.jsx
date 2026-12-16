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
  totalDuration = 0,
  isDark = true,
  onSelectClip,
  selectedClipId,
}) {
  const [zoom, setZoom] = useState(1.0);
  const [snapMode, setSnapMode] = useState('Bar');
  const timelineRef = useRef(null);
  const isDraggingPlayheadRef = useRef(false);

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
    setCurrentTime((x / rect.width) * totalDuration);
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
    const handlePointerUp = () => { isDraggingPlayheadRef.current = false; };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalDuration]);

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
      isDark ? "bg-[#03071B]/95 border-white/10" : "bg-white border-gray-200 shadow-sm"
    )}>
      <div className={cn(
        "flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b text-xs",
        isDark ? "bg-white/5 border-white/10" : "bg-gray-50 border-gray-200"
      )}>
        <div className="flex items-center gap-2">
          <label htmlFor="audio-snap-select" className="text-gray-400 font-medium">Snap:</label>
          <select
            id="audio-snap-select"
            aria-label="Snap:"
            value={snapMode}
            onChange={(e) => setSnapMode(e.target.value)}
            className={cn(
              "min-h-[44px] rounded-xl px-3 border text-xs font-semibold outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
              isDark ? "bg-[#0B1130] border-white/10 text-white" : "bg-white border-gray-300 text-gray-900"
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
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
              isDark ? "hover:bg-white/10 text-gray-300 hover:text-white" : "hover:bg-slate-200 text-slate-600 hover:text-slate-900"
            )}
            title="Zoom Out"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className={cn("font-mono tabular-nums text-xs font-bold min-w-[44px] text-center", isDark ? "text-arvdoul-purple-400" : "text-arvdoul-purple-700")}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.2).toFixed(1))))}
            aria-label="Zoom in"
            className={cn(
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
              isDark ? "hover:bg-white/10 text-gray-300 hover:text-white" : "hover:bg-slate-200 text-slate-600 hover:text-slate-900"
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
              "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
              isDark ? "hover:bg-white/10 text-gray-300 hover:text-white" : "hover:bg-slate-200 text-slate-600 hover:text-slate-900"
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
          isDark ? "bg-[#060B24]" : "bg-gray-50/70"
        )}>
          <div className="flex items-center justify-between px-3 border-b border-inherit h-12">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Tracks</span>
            <button
              type="button"
              onClick={addTrack}
              aria-label="Add New Track"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-arvdoul-gradient text-white cursor-pointer hover:brightness-110 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
              title="Add New Track"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          {tracks.length === 0 && (
            <div className="p-4 text-xs text-gray-500">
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
                    <Icon className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" aria-hidden="true" />
                    <span className={cn("text-xs font-bold truncate", isDark ? "text-white" : "text-slate-900")}>{t.name}</span>
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => toggleField(t.id, 'muted')}
                      aria-label={`Mute ${t.name}`}
                      aria-pressed={t.muted}
                      className={cn(
                        "min-w-[44px] min-h-[44px] rounded-lg text-[11px] font-bold flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
                        t.muted
                          ? "bg-rose-500 text-white"
                          : isDark
                          ? "bg-white/5 text-gray-300 hover:bg-white/10"
                          : "bg-slate-200 text-slate-700 hover:bg-slate-300"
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
                        "min-w-[44px] min-h-[44px] rounded-lg text-[11px] font-bold flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
                        t.solo
                          ? "bg-amber-500 text-white"
                          : isDark
                          ? "bg-white/5 text-gray-300 hover:bg-white/10"
                          : "bg-slate-200 text-slate-700 hover:bg-slate-300"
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
                        "min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
                        t.locked
                          ? "bg-amber-500/15 text-amber-400"
                          : isDark ? "text-gray-400 hover:text-white hover:bg-white/5" : "text-slate-500 hover:text-slate-900 hover:bg-slate-200"
                      )}
                      title="Lock Track"
                    >
                      {t.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTrack(t.id)}
                      aria-label={`Remove ${t.name}`}
                      className="min-w-[44px] min-h-[44px] rounded-lg flex items-center justify-center text-gray-400 hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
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
                        className="w-full h-1.5 accent-arvdoul-purple bg-gray-700/60 rounded-lg cursor-pointer"
                        aria-label={`${t.name} volume`}
                      />
                      <span className="text-[10px] font-mono tabular-nums text-gray-400 w-12 text-right">
                        {t.volume > 0 ? `+${t.volume}` : t.volume} dB
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-gray-500 w-6">Pan</span>
                      <input
                        type="range"
                        min="-50"
                        max="50"
                        step="1"
                        value={t.pan}
                        onChange={(e) => updateTrackPan(t.id, e.target.value)}
                        className="w-full h-1.5 accent-arvdoul-indigo bg-gray-700/60 rounded-lg cursor-pointer"
                        aria-label={`${t.name} pan`}
                      />
                      <span className="text-[10px] font-mono tabular-nums text-gray-400 w-8 text-right">
                        {t.pan === 0 ? 'C' : t.pan > 0 ? `R${t.pan}` : `L${Math.abs(t.pan)}`}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex-1 overflow-x-auto relative touch-none" ref={timelineRef} onPointerDown={handleTimelinePointerDown}>
          <div style={{ minWidth: `${Math.round(600 * zoom)}px` }}>
            <div className={cn(
              "h-12 border-b border-inherit flex items-end relative select-none cursor-pointer",
              isDark ? "bg-[#060B24]" : "bg-gray-100/70"
            )}>
              {rulerTicks.map((tick) => (
                <div
                  key={tick}
                  className={cn("absolute bottom-0 border-l pl-1.5 pb-1.5", isDark ? "border-white/20" : "border-slate-300")}
                  style={{ left: `${(tick / duration) * 100}%` }}
                >
                  <span className={cn("text-[10px] font-mono tabular-nums", isDark ? "text-gray-400" : "text-slate-600")}>{formatSeconds(tick)}</span>
                </div>
              ))}

              {totalDuration > 0 && (
                <div
                  className="absolute top-0 bottom-0 z-30 pointer-events-none"
                  style={{ left: `${(currentTime / duration) * 100}%` }}
                >
                  <div className="px-2 py-0.5 rounded-full bg-arvdoul-gradient text-white text-[9px] font-mono tabular-nums font-bold -translate-x-1/2 shadow-lg">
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
                <div className="h-36 flex items-center justify-center text-xs text-gray-500">
                  Timeline is empty — there is no audio in this session yet.
                </div>
              )}

              {tracks.map((t) => (
                <div
                  key={t.id}
                  className={cn(
                    "h-36 relative flex items-center overflow-hidden transition-colors",
                    isDark ? "bg-[#020514]/60 hover:bg-[#060B24]/40" : "bg-gray-50/30 hover:bg-gray-100/40"
                  )}
                >
                  <div className="absolute inset-0 grid grid-cols-8 pointer-events-none opacity-10">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className={cn("border-r", isDark ? "border-white" : "border-slate-400")} />
                    ))}
                  </div>

                  {t.clips.length === 0 && (
                    <span className={cn("pl-4 text-xs", isDark ? "text-gray-500" : "text-slate-400")}>Empty track</span>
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
                          "absolute h-24 rounded-xl border p-2 flex flex-col justify-between shadow-md cursor-pointer transition-all overflow-hidden group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500",
                          isSelected
                            ? isDark
                              ? "ring-2 ring-white scale-[1.01]"
                              : "ring-2 ring-arvdoul-purple-600 scale-[1.01]"
                            : "hover:brightness-110"
                        )}
                        style={{ left, width, backgroundColor: `${t.color}26`, borderColor: t.color }}
                      >
                        <div className={cn(
                          "flex items-center justify-between gap-2 text-[11px] font-bold z-10",
                          isDark ? "text-white" : "text-slate-900"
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
                          <span className={cn("text-[10px] z-10", isDark ? "text-gray-300/70" : "text-slate-600")}>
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
