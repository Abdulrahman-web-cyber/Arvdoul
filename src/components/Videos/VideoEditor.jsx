import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
// src/components/Videos/VideoEditor.jsx
//
// Video editing capabilities with trim, filters, text, music

import { useState, useRef, useEffect, memo } from "react";
import { motion } from "framer-motion";
import { X, Scissors, Sparkles, Type, Music, Gauge, Image, Calendar, Check, Play, Pause, Upload, Trash2 } from "lucide-react";
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useSuppressBottomNav } from '../../context/LayoutChromeContext.jsx';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { formatDuration } from "../../utils/videoUtils";
import { toast } from 'sonner';
import PropTypes from 'prop-types';
import { LazyImage } from '../Shared/LazyImage';

/**
 * VideoEditor - Video editing interface with trim, filters, text, music
 */
const VideoEditor = memo(({
  videoFile,
  onSave,
  onCancel,
  maxDuration = 90,
}) => {
  useSuppressBottomNav(true);
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const videoRef = useRef(null);
  const audioInputRef = useRef(null);
  const [videoUrl, setVideoUrl] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const previewStageRef = useRef(null);
  const draggingOverlayIdRef = useRef(null);
  const didDragOverlayRef = useRef(false);
  const [activeOverlayId, setActiveOverlayId] = useState(null);
  // Editing states
  const [activeTab, setActiveTab] = useState('trim');
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(maxDuration);
  const [filter, setFilter] = useState('none');
  const [textOverlays, setTextOverlays] = useState([]);
  const [selectedTrack, setSelectedTrack] = useState(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [coverFrames, setCoverFrames] = useState([]);
  const [coverFrame, setCoverFrame] = useState(null);
  const [scheduleDate, setScheduleDate] = useState(null);

  // Create and cleanly revoke object URL for videoFile
  useEffect(() => {
    if (!videoFile) {
      setVideoUrl(null);
      return;
    }
    const url = URL.createObjectURL(videoFile);
    setVideoUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [videoFile]);

  // Revoke selected custom audio URL on change/unmount
  useEffect(() => {
    return () => {
      if (selectedTrack?.url) URL.revokeObjectURL(selectedTrack.url);
    };
  }, [selectedTrack?.url]);

  // Apply playback speed cleanly
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  // Capture real cover frame thumbnails from videoUrl
  useEffect(() => {
    if (!videoUrl || typeof document === 'undefined') {
      setCoverFrames([]);
      return;
    }
    let cancelled = false;
    const probe = document.createElement('video');
    probe.muted = true;
    probe.playsInline = true;
    probe.preload = 'metadata';
    probe.src = videoUrl;

    const extract = async () => {
      try {
        await new Promise((res, rej) => {
          if (probe.readyState >= 1) return res();
          probe.addEventListener('loadedmetadata', res, { once: true });
          probe.addEventListener('error', rej, { once: true });
        });
        const totalDur = Number.isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 0;
        if (!totalDur || cancelled) return;
        const count = 6;
        const frames = [];
        for (let i = 0; i < count; i++) {
          if (cancelled) break;
          const timeSec = Number((((i + 0.5) / count) * totalDur).toFixed(2));
          probe.currentTime = timeSec;
          await new Promise((res) => {
            const done = () => { probe.removeEventListener('seeked', done); res(); };
            probe.addEventListener('seeked', done);
            setTimeout(res, 500);
          });
          if (probe.videoWidth > 0 && probe.videoHeight > 0) {
            const w = 160;
            const h = Math.max(1, Math.round((probe.videoHeight / probe.videoWidth) * w));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(probe, 0, 0, w, h);
              frames.push({ timeSec, dataUrl: canvas.toDataURL('image/jpeg', 0.72) });
            }
          }
        }
        if (!cancelled) setCoverFrames(frames);
      } catch (err) {
        __log.warn('[VideoEditor] Failed to extract cover frames:', err?.message || err);
        if (!cancelled) setCoverFrames([]);
      } finally {
        try { probe.removeAttribute('src'); probe.load(); } catch (error) { logIgnored('src/components/Videos/VideoEditor.jsx:130')(error); /* noop */ }
      }
    };

    void extract();
    return () => {
      cancelled = true;
      try { probe.removeAttribute('src'); probe.load(); } catch (error) { logIgnored('src/components/Videos/VideoEditor.jsx:137')(error); /* noop */ }
    };
  }, [videoUrl]);

  // Filter options
  const filters = [
    { id: 'none', name: 'Original', css: '' },
    { id: 'vintage', name: 'Vintage', css: 'sepia(0.4) contrast(1.1) brightness(0.9)' },
    { id: 'bw', name: 'B&W', css: 'grayscale(1) contrast(1.1)' },
    { id: 'warm', name: 'Warm', css: 'sepia(0.3) saturate(1.3) brightness(1.05)' },
    { id: 'cool', name: 'Cool', css: 'saturate(0.9) hue-rotate(20deg) brightness(1.05)' },
    { id: 'cinematic', name: 'Cinematic', css: 'contrast(1.15) brightness(0.95) saturate(0.9) hue-rotate(-5deg)' },
  ];

  // Speed options
  const speedOptions = [
    { value: 0.25, label: '0.25x' },
    { value: 0.5, label: '0.5x' },
    { value: 1, label: '1x' },
    { value: 1.5, label: '1.5x' },
    { value: 2, label: '2x' },
  ];

  // Tabs
  const tabs = [
    { id: 'trim', icon: Scissors, label: 'Trim' },
    { id: 'filter', icon: Sparkles, label: 'Filter' },
    { id: 'text', icon: Type, label: 'Text' },
    { id: 'music', icon: Music, label: 'Music' },
    { id: 'speed', icon: Gauge, label: 'Speed' },
    { id: 'cover', icon: Image, label: 'Cover' },
    { id: 'schedule', icon: Calendar, label: 'Schedule' },
  ];

  // Handle video time update and enforce trim loop window
  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    if (trimEnd > trimStart && v.currentTime >= trimEnd) {
      v.currentTime = trimStart;
      if (isPlaying) {
        v.pause();
        setIsPlaying(false);
      }
    }
    setCurrentTime(v.currentTime);
  };

  // Handle loaded metadata
  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      const dur = videoRef.current.duration || 0;
      setDuration(dur);
      setTrimEnd(Math.min(dur || maxDuration, maxDuration));
      videoRef.current.playbackRate = playbackSpeed;
    }
  };

  // Toggle play/pause
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (isPlaying) {
      v.pause();
      setIsPlaying(false);
    } else {
      if (v.currentTime < trimStart || v.currentTime >= trimEnd) {
        v.currentTime = trimStart;
      }
      v.playbackRate = playbackSpeed;
      v.play().catch(logIgnored('src/components/Videos/VideoEditor.jsx:199'));
      setIsPlaying(true);
    }
  };

  // Add text overlay
  const addTextOverlay = () => {
    const newText = {
      id: Date.now(),
      text: 'Your text here',
      x: 50,
      y: 50,
      fontSize: 24,
      color: '#ffffff',
      fontFamily: 'Inter',
    };
    setTextOverlays((prev) => [...prev, newText]);
    setActiveOverlayId(newText.id);
  };

  // Remove text overlay
  const removeTextOverlay = (id) => {
    setTextOverlays((prev) => prev.filter((t) => t.id !== id));
    setActiveOverlayId((prev) => (prev === id ? null : prev));
  };

  const handleSelectAudioFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSelectedTrack({
      name: file.name,
      size: file.size,
      type: file.type,
      url,
      file,
    });
    toast.success(`Selected audio: ${file.name}`);
  };

  // Handle save
  const handleSave = () => {
    let validSchedule = scheduleDate;
    if (scheduleDate) {
      const parsed = new Date(scheduleDate);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() < Date.now() - 60000) {
        toast.error('Please pick a future publish date and time, or clear the schedule.');
        return;
      }
      validSchedule = parsed.toISOString();
    }
    const editedVideo = {
      originalFile: videoFile,
      trimStart,
      trimEnd,
      filter,
      textOverlays,
      audioTrack: selectedTrack,
      playbackSpeed,
      coverFrame,
      scheduleDate: validSchedule,
    };
    onSave?.(editedVideo);
    toast.success('Video edits saved!');
  };

  // Get current filter CSS
  const currentFilter = filters.find((f) => f.id === filter)?.css || '';
  const effectiveDuration = Math.max(0.5, duration || maxDuration);
  const minTrimGap = Math.max(0.2, Math.min(1, effectiveDuration * 0.2));
  const nowLocalMin = (() => {
    const d = new Date(Date.now() + 60000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  })();

  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';

  // Keyboard shortcuts for Quick VideoEditor
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel?.();
        return;
      }
      if (!activeOverlayId) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        removeTextOverlay(activeOverlayId);
        return;
      }
      const step = e.shiftKey ? 5 : 1;
      const moveMap = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const delta = moveMap[e.key];
      if (!delta) return;
      e.preventDefault();
      setTextOverlays((prev) =>
        prev.map((t) =>
          t.id === activeOverlayId
            ? {
                ...t,
                x: Number(Math.min(92, Math.max(8, t.x + delta[0])).toFixed(1)),
                y: Number(Math.min(92, Math.max(8, t.y + delta[1])).toFixed(1)),
              }
            : t
        )
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeOverlayId, onCancel]);

  return (
    <motion.div
      initial={motionEnabled ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={motionEnabled ? { opacity: 0 } : undefined}
      className="fixed inset-0 z-[120] flex flex-col bg-black text-onmedia"
    >
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-white/10">
        <motion.button
          type="button"
          whileTap={motionEnabled ? { scale: 0.9 } : undefined}
          onClick={onCancel}
          aria-label="Cancel editing"
          className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 ${focusRing}`}
        >
          <X className="w-6 h-6 text-onmedia" />
        </motion.button>

        <h1 className="text-onmedia font-bold text-lg">Edit Video</h1>

        <motion.button
          type="button"
          whileTap={motionEnabled ? { scale: 0.9 } : undefined}
          onClick={handleSave}
          className={`min-h-[44px] px-4 py-2 rounded-full text-onmedia font-semibold flex items-center gap-2 ${focusRing}`}
          style={{ background: BRAND_GRADIENT }}
        >
          <Check className="w-4 h-4" />
          Save
        </motion.button>
      </div>

      {/* Video Preview */}
      <div
        ref={previewStageRef}
        role="button"
        tabIndex={0}
        aria-label={isPlaying ? 'Pause video' : 'Play video'}
        onClick={() => {
          if (didDragOverlayRef.current) {
            didDragOverlayRef.current = false;
            return;
          }
          togglePlay();
        }}
        onPointerMove={(e) => {
          if (!draggingOverlayIdRef.current || !previewStageRef.current) return;
          const rect = previewStageRef.current.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          didDragOverlayRef.current = true;
          const nextX = Math.min(92, Math.max(8, ((e.clientX - rect.left) / rect.width) * 100));
          const nextY = Math.min(92, Math.max(8, ((e.clientY - rect.top) / rect.height) * 100));
          const dragId = draggingOverlayIdRef.current;
          setTextOverlays((prev) =>
            prev.map((t) =>
              t.id === dragId ? { ...t, x: Number(nextX.toFixed(1)), y: Number(nextY.toFixed(1)) } : t
            )
          );
        }}
        onPointerUp={() => {
          draggingOverlayIdRef.current = null;
        }}
        onPointerCancel={() => {
          draggingOverlayIdRef.current = null;
        }}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            togglePlay();
          }
        }}
        className={`flex-1 relative flex items-center justify-center bg-arv-canvas cursor-pointer overflow-hidden ${focusRing}`}
      >
        {videoUrl ? (
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            className="max-w-full max-h-full object-contain"
            style={{ filter: currentFilter }}
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
          />
        ) : (
          <div className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]">No video selected</div>
        )}

        {/* Play/Pause Overlay */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className={`w-16 h-16 rounded-full bg-black/50 flex items-center justify-center transition-opacity ${
            blurEnabled ? 'backdrop-blur' : ''
          } ${isPlaying ? 'opacity-0 hover:opacity-100' : 'opacity-100'}`}>
            {isPlaying ? (
              <Pause className="w-8 h-8 text-onmedia fill-white" />
            ) : (
              <Play className="w-8 h-8 text-onmedia fill-white ml-1" />
            )}
          </div>
        </div>

        {/* Text Overlays Preview (pointer & keyboard draggable) */}
        {textOverlays.map((overlay) => (
          <div
            key={overlay.id}
            role="button"
            tabIndex={0}
            aria-label={`Text overlay: ${overlay.text}. Use arrow keys to position.`}
            onClick={(e) => {
              e.stopPropagation();
              setActiveOverlayId(overlay.id);
              setActiveTab('text');
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              draggingOverlayIdRef.current = overlay.id;
              didDragOverlayRef.current = false;
              setActiveOverlayId(overlay.id);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                setActiveOverlayId(overlay.id);
                setActiveTab('text');
              }
            }}
            className={`absolute font-bold drop-shadow select-none touch-none cursor-move px-2 py-1 rounded-lg ${focusRing} ${
              activeOverlayId === overlay.id ? 'ring-2 ring-arvdoul-purple/80 bg-black/25' : ''
            }`}
            style={{
              left: `${overlay.x}%`,
              top: `${overlay.y}%`,
              transform: 'translate(-50%, -50%)',
              color: overlay.color,
              fontSize: `${overlay.fontSize}px`,
              fontFamily: overlay.fontFamily,
            }}
          >
            {overlay.text}
          </div>
        ))}
      </div>

      {/* Time Display */}
      <div className="px-4 py-2 flex items-center justify-between text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] text-sm font-mono tabular-nums">
        <span>{formatDuration(currentTime)}</span>
        <span className="text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]">/</span>
        <span>{formatDuration(duration || maxDuration)}</span>
      </div>

      {/* Trim Slider */}
      {activeTab === 'trim' && (
        <div className="px-4 pb-4 space-y-2.5">
          <div className="relative h-12 bg-white/10 rounded-full overflow-hidden">
            <div className="absolute inset-0 flex items-center">
              <div
                className="absolute h-full bg-arvdoul-purple/35 pointer-events-none"
                style={{
                  left: `${(trimStart / effectiveDuration) * 100}%`,
                  width: `${Math.max(0, ((trimEnd - trimStart) / effectiveDuration) * 100)}%`,
                }}
              />
              <input
                aria-label="Trim start"
                type="range"
                min={0}
                max={effectiveDuration}
                step={0.1}
                value={trimStart}
                onChange={(e) => setTrimStart(Math.min(parseFloat(e.target.value), Math.max(0, trimEnd - minTrimGap)))}
                className="absolute inset-0 w-full h-full appearance-none bg-transparent pointer-events-none z-20 [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 [&::-webkit-slider-thumb]:h-12 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:cursor-ew-resize [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:w-6 [&::-moz-range-thumb]:h-12 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:cursor-ew-resize"
              />
              <input
                aria-label="Trim end"
                type="range"
                min={0}
                max={effectiveDuration}
                step={0.1}
                value={trimEnd}
                onChange={(e) => setTrimEnd(Math.max(parseFloat(e.target.value), Math.min(effectiveDuration, trimStart + minTrimGap)))}
                className="absolute inset-0 w-full h-full appearance-none bg-transparent pointer-events-none z-20 [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 [&::-webkit-slider-thumb]:h-12 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-arvdoul-purple [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:cursor-ew-resize [&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:w-6 [&::-moz-range-thumb]:h-12 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-arvdoul-purple [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:cursor-ew-resize"
              />
            </div>
          </div>
          <div className="flex items-center justify-between text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] text-xs gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Nudge trim start back"
                onClick={() => setTrimStart((s) => Math.max(0, Number((s - 0.5).toFixed(1))))}
                className={`min-h-[44px] min-w-[44px] px-2 rounded-lg bg-white/10 hover:bg-white/20 font-mono tabular-nums ${focusRing}`}
              >
                -0.5s
              </button>
              <span className="tabular-nums">Start: {formatDuration(trimStart)}</span>
            </div>
            <span className="tabular-nums font-medium text-[var(--arv-brand-violet)]">Clip: {formatDuration(Math.max(0, trimEnd - trimStart))}</span>
            <div className="flex items-center gap-1">
              <span className="tabular-nums">End: {formatDuration(trimEnd)}</span>
              <button
                type="button"
                aria-label="Nudge trim end forward"
                onClick={() => setTrimEnd((end) => Math.min(effectiveDuration, Number((end + 0.5).toFixed(1))))}
                className={`min-h-[44px] min-w-[44px] px-2 rounded-lg bg-white/10 hover:bg-white/20 font-mono tabular-nums ${focusRing}`}
              >
                +0.5s
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab Content */}
      {activeTab === 'filter' && (
        <div className="px-4 pb-4 grid grid-cols-3 gap-3">
          {filters.map((f) => (
            <motion.button
              type="button"
              key={f.id}
              aria-pressed={filter === f.id}
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={() => setFilter(f.id)}
              className={`min-h-[44px] p-3 rounded-xl border-2 transition-colors ${focusRing} ${
                filter === f.id
                  ? 'border-arvdoul-purple bg-arvdoul-purple/20'
                  : 'border-white/10 bg-white/5'
              }`}
            >
              <div className="aspect-video rounded-lg mb-2" style={{ background: BRAND_GRADIENT, filter: f.css }} />
              <span className="text-onmedia text-xs">{f.name}</span>
            </motion.button>
          ))}
        </div>
      )}

      {activeTab === 'text' && (
        <div className="px-4 pb-4 space-y-4 max-h-64 overflow-y-auto">
          <motion.button
            type="button"
            whileTap={motionEnabled ? { scale: 0.95 } : undefined}
            onClick={addTextOverlay}
            className={`w-full min-h-[44px] p-3.5 rounded-xl border-2 border-dashed border-white/20 hover:border-arvdoul-purple text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] flex items-center justify-center gap-2 ${focusRing}`}
          >
            <Type className="w-5 h-5" />
            Add Text
          </motion.button>
          <div className="space-y-2">
            {textOverlays.map((overlay) => (
              <div key={overlay.id} className="space-y-2 p-3 rounded-xl bg-white/5 border border-white/10">
                <div className="flex items-center gap-3">
                  <input
                    aria-label="Overlay text"
                    type="text"
                    value={overlay.text}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTextOverlays((prev) => prev.map((t) => (t.id === overlay.id ? { ...t, text: val } : t)));
                    }}
                    className={`flex-1 min-h-[44px] bg-transparent text-onmedia border-b border-white/20 focus:outline-none focus:border-arvdoul-purple`}
                  />
                  <input
                    aria-label="Text color"
                    type="color"
                    value={overlay.color}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTextOverlays((prev) => prev.map((t) => (t.id === overlay.id ? { ...t, color: val } : t)));
                    }}
                    className={`w-11 h-11 rounded cursor-pointer bg-transparent ${focusRing}`}
                  />
                  <button
                    type="button"
                    onClick={() => removeTextOverlay(overlay.id)}
                    aria-label="Remove text overlay"
                    className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] ${focusRing}`}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex items-center gap-3 text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">
                  <span>Size</span>
                  <input
                    aria-label="Overlay text size"
                    type="range"
                    min={14}
                    max={56}
                    value={overlay.fontSize}
                    onChange={(e) => {
                      const size = Number(e.target.value);
                      setTextOverlays((prev) => prev.map((t) => (t.id === overlay.id ? { ...t, fontSize: size } : t)));
                    }}
                    className={`flex-1 accent-arvdoul-purple cursor-pointer ${focusRing}`}
                  />
                  <span className="font-mono tabular-nums w-10 text-right">{overlay.fontSize}px</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'music' && (
        <div className="px-4 pb-4 space-y-3">
          <input
            ref={audioInputRef}
            aria-label="Upload audio track"
            type="file"
            accept="audio/*"
            onChange={handleSelectAudioFile}
            className="hidden"
          />
          <motion.button
            type="button"
            whileTap={motionEnabled ? { scale: 0.97 } : undefined}
            onClick={() => audioInputRef.current?.click()}
            className={`w-full min-h-[48px] p-4 rounded-xl border-2 border-dashed border-white/20 hover:border-arvdoul-purple text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] flex items-center justify-center gap-2 ${focusRing}`}
          >
            <Upload className="w-5 h-5 text-[var(--arv-brand-violet)]" />
            <span>Import Audio Track From Device</span>
          </motion.button>

          {selectedTrack ? (
            <div className="p-3.5 rounded-xl bg-arvdoul-purple/15 border border-arvdoul-purple/40 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0" style={{ background: BRAND_GRADIENT }}>
                  <Music className="w-5 h-5 text-onmedia" />
                </div>
                <div className="min-w-0">
                  <p className="text-onmedia text-sm font-medium truncate">{selectedTrack.name}</p>
                  <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] text-xs tabular-nums">{(selectedTrack.size / 1024 / 1024).toFixed(2)} MB</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTrack(null)}
                aria-label="Remove audio track"
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] ${focusRing}`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <p className="text-xs text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-center">No external audio track attached.</p>
          )}
        </div>
      )}

      {activeTab === 'speed' && (
        <div className="px-4 pb-4 grid grid-cols-5 gap-2">
          {speedOptions.map((opt) => (
            <motion.button
              type="button"
              key={opt.value}
              aria-pressed={playbackSpeed === opt.value}
              whileTap={motionEnabled ? { scale: 0.95 } : undefined}
              onClick={() => setPlaybackSpeed(opt.value)}
              className={`min-h-[44px] p-3 rounded-xl text-center tabular-nums transition-colors ${focusRing} ${
                playbackSpeed === opt.value
                  ? 'text-onmedia font-semibold'
                  : 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] hover:bg-white/15'
              }`}
              style={playbackSpeed === opt.value ? { background: BRAND_GRADIENT } : undefined}
            >
              {opt.label}
            </motion.button>
          ))}
        </div>
      )}

      {activeTab === 'cover' && (
        <div className="px-4 pb-4">
          <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] text-sm mb-3">Select a real video frame as your cover</p>
          {coverFrames.length > 0 ? (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {coverFrames.map((frame) => (
                <motion.button
                  type="button"
                  key={frame.timeSec}
                  aria-pressed={coverFrame?.timeSec === frame.timeSec}
                  whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                  onClick={() => setCoverFrame(frame)}
                  className={`min-h-[44px] relative aspect-video rounded-lg bg-white/10 border-2 overflow-hidden ${focusRing} ${
                    coverFrame?.timeSec === frame.timeSec ? 'border-arvdoul-purple' : 'border-transparent'
                  }`}
                >
                  <LazyImage src={frame.dataUrl} alt={`Frame at ${frame.timeSec}s`} className="w-full h-full object-cover" />
                  <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/70 text-[10px] text-onmedia font-mono tabular-nums">
                    {formatDuration(frame.timeSec)}
                  </span>
                </motion.button>
              ))}
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-xs text-center">
              Load a video clip to extract cover thumbnails.
            </div>
          )}
        </div>
      )}

      {activeTab === 'schedule' && (
        <div className="px-4 pb-4 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] text-sm">Choose when to publish your video</p>
            {scheduleDate && (
              <button
                type="button"
                onClick={() => setScheduleDate(null)}
                className={`min-h-[44px] px-3 rounded-lg text-xs text-[var(--arv-error)] hover:underline ${focusRing}`}
              >
                Clear
              </button>
            )}
          </div>
          <input
            aria-label="Choose when to publish your video"
            type="datetime-local"
            min={nowLocalMin}
            value={scheduleDate || ''}
            onChange={(e) => setScheduleDate(e.target.value || null)}
            className={`w-full min-h-[44px] p-4 rounded-xl bg-white/10 text-onmedia border border-white/10 focus:outline-none focus:border-arvdoul-purple [color-scheme:dark]`}
          />
          {scheduleDate && (
            <p className="text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] text-sm">
              Will be published on {new Date(scheduleDate).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {/* Bottom Navigation */}
      <div className={`flex border-t border-white/10 bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] pb-[env(safe-area-inset-bottom)] ${blurEnabled ? 'backdrop-blur' : ''}`}>
        {tabs.map((tab) => (
          <motion.button
            key={tab.id}
            type="button"
            aria-pressed={activeTab === tab.id}
            whileTap={motionEnabled ? { scale: 0.95 } : undefined}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 min-h-[48px] flex flex-col items-center justify-center gap-1 py-2 transition-colors ${focusRing} ${
              activeTab === tab.id ? 'text-[var(--arv-brand-violet)]' : 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)] hover:text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]'
            }`}
          >
            <tab.icon className="w-5 h-5" />
            <span className="text-xs">{tab.label}</span>
          </motion.button>
        ))}
      </div>
    </motion.div>
  );
});

VideoEditor.displayName = 'VideoEditor';

VideoEditor.propTypes = {
  videoFile: PropTypes.object,
  onSave: PropTypes.func,
  onCancel: PropTypes.func,
  maxDuration: PropTypes.number,
};

export default VideoEditor;
