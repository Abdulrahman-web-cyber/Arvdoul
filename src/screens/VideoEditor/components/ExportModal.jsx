import { logIgnored } from '../../../utils/logIgnored.js';
// src/screens/VideoEditor/components/ExportModal.jsx
//
// client-side renderer: seeks every clip frame-by-frame onto an
// offscreen canvas, records the canvas stream with MediaRecorder, and
// produces a genuine .webm file the user can download or post. Progress is
// real (rendered frames / total frames). No fabricated URLs, no fake
// percentages, no demo videos.

import { useState, useEffect, useRef } from "react";
import PropTypes from 'prop-types';
import { motion } from "framer-motion";
import {
  X, Download, Share2, CheckCircle2, Film,
  AlertTriangle, HardDrive
} from 'lucide-react';
import { useTheme } from "../../../context/ThemeContext";
import { useDialogA11y } from '../../../hooks/useDialogA11y.js';
import { RESOLUTION_PRESETS, FILTERS_LIST } from '../constants';
import { useNavigate } from 'react-router-dom';
import { brandRgba } from '../../../design-system/tokens.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function ExportModal({
  isOpen,
  onClose,
  projectName = 'ARVDOUL Video Project',
  duration = 0,
  currentResolution,
  tracks = [],
  filterId = 'none',
  adjustments = null,
  activeEffect = 'none',
  layerOpacity = 100,
  stabilizeMode = 'off',
  isMuted = false,
  volume = 1,
  returnTo = null,
  draftId = null,
  mediaId = null,
}) {
  const { isDark } = useTheme();
  const navigate = useNavigate();
  const [selectedRes, setSelectedRes] = useState(currentResolution || RESOLUTION_PRESETS[0]);
  const [format, setFormat] = useState('webm'); // webm only — MediaRecorder native
  const [frameRate, setFrameRate] = useState(30); // 30 | 24 (60 is unreliable on web)
  const [quality, setQuality] = useState('high'); // ultra | high | medium
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportComplete, setExportComplete] = useState(false);
  const [exportedUrl, setExportedUrl] = useState(null);
  const [exportedBlob, setExportedBlob] = useState(null);
  const [exportError, setExportError] = useState(null);
  const [exportWarning, setExportWarning] = useState(null);
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: isOpen,
    onClose: () => { if (!isExporting) onClose?.(); },
  });
  const cancelRef = useRef(false);
  const handedOffUrlRef = useRef(null);
  const ownedUrlsRef = useRef([]);

  useEffect(() => {
    if (currentResolution) setSelectedRes(currentResolution);
  }, [currentResolution]);

  useEffect(() => {
    if (!isOpen) {
      cancelRef.current = true;
      setExportError(null);
      setExportWarning(null);
      setExportComplete(false);
      setExportProgress(0);
      setExportedBlob(null);
      setExportedUrl((current) => {
        if (current && current !== handedOffUrlRef.current) {
          try { URL.revokeObjectURL(current); } catch (error) { logIgnored('ExportModal:revoke-on-close')(error); }
        }
        return null;
      });
    } else {
      cancelRef.current = false;
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
      ownedUrlsRef.current.forEach((url) => {
        if (url && url !== handedOffUrlRef.current) {
          URL.revokeObjectURL(url);
        }
      });
      ownedUrlsRef.current = [];
    };
  }, []);

  const allClips = (tracks || []).flatMap((t) =>
    (t.clips || []).map((c) => ({
      ...c,
      trackId: t.id,
      trackVisible: t.visible !== false,
      trackMuted: Boolean(t.muted || t.visible === false),
    }))
  );
  const visibleClips = allClips.filter((c) => c.visible !== false && c.trackVisible);
  const videoClips = visibleClips.filter((c) => c.type === 'video' && c.url);
  const audioClips = visibleClips.filter((c) => c.type === 'audio' && c.url);
  const textClips = visibleClips.filter((c) => c.type === 'text');
  const stickerClips = visibleClips.filter((c) => c.type === 'sticker');
  const overlayClips = visibleClips.filter((c) => c.type === 'overlay');

  const computedTotal = Math.max(
    0,
    ...visibleClips.map((c) => (c.startTime || 0) + (c.duration || 0))
  );
  const total = computedTotal > 0 ? computedTotal : Number(duration) || 0;

  const activeFilterCss = FILTERS_LIST.find((f) => f.id === filterId)?.css || '';
  const adjCss = adjustments
    ? `brightness(${adjustments.brightness ?? 100}%) contrast(${adjustments.contrast ?? 100}%) saturate(${adjustments.saturate ?? 100}%) blur(${adjustments.blur ?? 0}px) hue-rotate(${adjustments.hueRotate ?? 0}deg) sepia(${adjustments.sepia ?? 0}%)`
    : '';
  const combinedFilterCss = `${activeFilterCss} ${adjCss}`.trim() || 'none';
  const globalOpacity = ((adjustments?.opacity ?? 100) / 100)
    * (Math.max(0, Math.min(100, Number(layerOpacity) || 100)) / 100);
  const stabilizeScale =
    stabilizeMode === 'action' ? 1.12
      : stabilizeMode === 'cinematic' ? 1.08
        : stabilizeMode === 'standard' ? 1.04
          : 1;

  const drawFrame = (ctx, W, H, t) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    let drewVideo = false;

    const activeClips = videoClips.filter((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0));
    for (const clip of activeClips) {
      const v = clip._videoEl;
      if (!v || v.readyState < 2 || !v.videoWidth) continue;
      ctx.save();
      ctx.filter = combinedFilterCss;
      ctx.globalAlpha = globalOpacity * ((clip.opacity ?? 100) / 100);
      const scale = Math.max(W / v.videoWidth, H / v.videoHeight) * stabilizeScale;
      const dw = v.videoWidth * scale;
      const dh = v.videoHeight * scale;
      if (clip.reversed) {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      if (activeEffect === 'mirror') {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
      ctx.restore();
      drewVideo = true;
    }

    // Active visual effects
    if (activeEffect === 'vhs') {
      ctx.save();
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      for (let y = 0; y < H; y += 6) {
        ctx.fillRect(0, y, W, 2);
      }
      ctx.restore();
    } else if (activeEffect === 'vignette') {
      ctx.save();
      const grad = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.25, W / 2, H / 2, Math.max(W, H) * 0.72);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.82)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    } else if (activeEffect === 'light_leak') {
      ctx.save();
      const grad = ctx.createLinearGradient(0, H, W, 0);
      grad.addColorStop(0, 'rgba(245,158,11,0.34)');
      grad.addColorStop(0.45, 'rgba(244,63,94,0.18)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    } else if (activeEffect === 'glow') {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = brandRgba(0.14);
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // Overlay gradients
    overlayClips
      .filter((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0))
      .forEach((c) => {
        ctx.save();
        const g = ctx.createLinearGradient(0, 0, W, H);
        const stops = c.gradientColors || ['rgba(168,85,247,0.4)', 'rgba(59,130,246,0.3)'];
        g.addColorStop(0, stops[0] || 'rgba(168,85,247,0.4)');
        g.addColorStop(1, stops[1] || 'rgba(59,130,246,0.3)');
        const rawOpacity = Number(c.opacity ?? 0.85);
        ctx.globalAlpha = rawOpacity > 1 ? rawOpacity / 100 : rawOpacity;
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      });

    // Text overlays (real normalized coordinates & typography)
    textClips
      .filter((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0))
      .forEach((c) => {
        ctx.save();
        const posX = ((c.position?.x ?? c.x ?? 50) / 100) * W;
        const posY = ((c.position?.y ?? c.y ?? 50) / 100) * H;
        const fontSize = Math.max(18, Math.round(((c.fontSize || 28) / 720) * H));
        const fontFamily = c.fontFamily || 'Plus Jakarta Sans, sans-serif';
        ctx.font = `700 ${fontSize}px ${fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const lines = String(c.text || c.title || 'Text').split('\n');
        const lineHeight = fontSize * 1.25;
        const maxWidth = Math.max(...lines.map((l) => ctx.measureText(l).width), 40);
        const boxW = maxWidth + fontSize * 1.1;
        const boxH = lines.length * lineHeight + fontSize * 0.45;

        if (c.bgColor && c.bgColor !== 'transparent') {
          ctx.fillStyle = c.bgColor;
          ctx.beginPath();
          if (typeof ctx.roundRect === 'function') {
            ctx.roundRect(posX - boxW / 2, posY - boxH / 2, boxW, boxH, 12);
          } else {
            ctx.rect(posX - boxW / 2, posY - boxH / 2, boxW, boxH);
          }
          ctx.fill();
        }

        ctx.shadowColor = 'rgba(0,0,0,0.85)';
        ctx.shadowBlur = 10;
        ctx.fillStyle = c.color || '#FFFFFF';
        const startY = posY - ((lines.length - 1) * lineHeight) / 2;
        lines.forEach((line, i) => {
          ctx.fillText(line, posX, startY + i * lineHeight);
        });
        ctx.restore();
      });

    // Sticker overlays (normalized coordinates & scale)
    stickerClips
      .filter((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0))
      .forEach((c) => {
        ctx.save();
        const posX = ((c.position?.x ?? c.x ?? 50) / 100) * W;
        const posY = ((c.position?.y ?? c.y ?? 50) / 100) * H;
        const scale = Number(c.scale ?? 1);
        const sizePx = Math.round(Math.max(24, ((c.size || 48) / 720) * H * scale * 1.5));
        ctx.font = `${sizePx}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.emoji || c.sticker || c.text || '✨', posX, posY);
        ctx.restore();
      });
    return drewVideo;
  };

  const handleStartExport = async () => {
    if (isExporting) return;
    cancelRef.current = false;
    setExportError(null);
    setExportComplete(false);
    if (exportedUrl && exportedUrl !== handedOffUrlRef.current) {
      URL.revokeObjectURL(exportedUrl);
    }
    setExportedUrl(null);
    setExportedBlob(null);

    if (total <= 0 || videoClips.length === 0) {
      setExportError('Nothing to render — add visible video clips to the timeline first.');
      return;
    }
    if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
      setExportError('This browser does not support canvas recording (MediaRecorder/captureStream). Use Chrome, Edge or Firefox.');
      return;
    }

    setIsExporting(true);
    setExportProgress(0);

    const W = selectedRes.width;
    const H = selectedRes.height;
    const fps = frameRate;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const clipEls = {};
    for (const c of videoClips) {
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.crossOrigin = 'anonymous';
      v.preload = 'auto';
      v.src = c.url;
      clipEls[c.id] = v;
      c._videoEl = v;
    }

    let audioCtx = null;
    let audioDest = null;
    const audioEntries = [];
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx && !isMuted) {
        audioCtx = new AudioCtx();
        audioDest = audioCtx.createMediaStreamDestination();
        const audibleClips = [...videoClips, ...audioClips].filter((c) => !c.trackMuted && !c.muted);
        for (const c of audibleClips) {
          const a = document.createElement('audio');
          a.src = c.url;
          a.crossOrigin = 'anonymous';
          a.preload = 'auto';
          const srcNode = audioCtx.createMediaElementSource(a);
          const gainNode = audioCtx.createGain();
          gainNode.gain.value = 0;
          srcNode.connect(gainNode);
          gainNode.connect(audioDest);
          audioEntries.push({ clip: c, el: a, gain: gainNode });
        }
      }
    } catch (error) {
      audioCtx = null;
      setExportWarning('Audio could not be attached to this export; the file will be silent.');
      logIgnored('ExportModal:audio-attach')(error);
    }

    let stream;
    const cleanupResources = () => {
      try {
        if (stream) stream.getTracks().forEach((tr) => tr.stop());
      } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:319')(error); /* noop */ }
      Object.values(clipEls).forEach((v) => {
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:321')(error); /* noop */ }
      });
      audioEntries.forEach(({ el }) => {
        try { el.pause(); el.removeAttribute('src'); el.load(); } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:324')(error); /* noop */ }
      });
      if (audioCtx) audioCtx.close().catch(logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:422'));
    };

    try {
      stream = canvas.captureStream(fps);
      if (audioDest) {
        audioDest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
      }
    } catch (err) {
      cleanupResources();
      setIsExporting(false);
      setExportError('Could not start the recording stream: ' + err.message);
      return;
    }

    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
      ? 'video/webm;codecs=vp9'
      : 'video/webm';
    const bitrate = quality === 'ultra' ? 45_000_000 : quality === 'high' ? 24_000_000 : 12_000_000;
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
    } catch {
      try {
        recorder = new MediaRecorder(stream, { videoBitsPerSecond: bitrate });
      } catch (recErr) {
        cleanupResources();
        setIsExporting(false);
        setExportError(recErr?.message || 'Could not initialize video recorder.');
        return;
      }
    }

    try {
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      const recorded = new Promise((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mime }));
      });
      recorder.start(200);

      const metadataResults = await Promise.all(Object.entries(clipEls).map(async ([clipId, v]) => {
        try {
          await Promise.race([
            new Promise((res, rej) => {
              if (v.readyState >= 2) return res();
              v.addEventListener('loadedmetadata', res, { once: true });
              v.addEventListener('error', rej, { once: true });
            }),
            sleep(8000).then(() => { throw new Error(`Timed out preparing clip ${clipId}`); }),
          ]);
          return { clipId, ok: true };
        } catch (error) {
          return { clipId, ok: false, error };
        }
      }));
      const failedMetadata = metadataResults.filter((result) => !result.ok);
      if (failedMetadata.length > 0) {
        throw new Error(`${failedMetadata.length} clip${failedMetadata.length === 1 ? '' : 's'} could not be decoded for export.`);
      }

      const totalFrames = Math.max(1, Math.round(total * fps));
      const step = 1 / fps;
      if (audioCtx) await audioCtx.resume().catch(logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:357'));

      // MediaRecorder captures the canvas in wall-clock time. Rendering frames
      // as fast as the loop allows produced a short, time-compressed file with
      // drifting audio, so pace each frame to its timestamp.
      const exportStartMs = performance.now();
      let drawnFrames = 0;
      let missingFrames = 0;
      for (let frame = 0; frame < totalFrames; frame++) {
        if (cancelRef.current) break;
        const t = frame * step;

        for (const entry of audioEntries) {
          const c = entry.clip;
          const speed = Number(c.speed) > 0 ? Number(c.speed) : 1;
          const active = t >= c.startTime && t <= c.startTime + (c.duration || 0);
          if (active) {
            const clipGain = Math.max(0, Math.min(1, volume * ((c.volume ?? 100) / 100)));
            entry.gain.gain.setValueAtTime(clipGain, audioCtx.currentTime);
            const targetAudioTime = Math.max(0, (t - (c.startTime || 0)) * speed + (c.trimStart || 0));
            if (Math.abs(entry.el.currentTime - targetAudioTime) > 0.25) {
              try { entry.el.currentTime = targetAudioTime; } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:401')(error); /* noop */ }
            }
            if (entry.el.paused) entry.el.play().catch(logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:375'));
          } else {
            entry.gain.gain.setValueAtTime(0, audioCtx.currentTime);
            if (!entry.el.paused) entry.el.pause();
          }
        }

        const active = videoClips.find((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0));
        if (active) {
          const v = clipEls[active.id];
          const speed = Number(active.speed) > 0 ? Number(active.speed) : 1;
          if (v) {
            const target = Math.max(
              0,
              Math.min(
                Math.max(0, (v.duration || 0) - 0.05),
                (t - active.startTime) * speed + (active.trimStart || 0)
              )
            );
            try {
              if (Math.abs(v.currentTime - target) > 0.03) {
                v.currentTime = target;
                await new Promise((res) => {
                  const onSeek = () => { v.removeEventListener('seeked', onSeek); res(); };
                  v.addEventListener('seeked', onSeek);
                  setTimeout(res, 400);
                });
              }
            } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:431')(error); /* frame skipped */ }
          }
        }

        const drew = drawFrame(ctx, W, H, t);
        const hasVideoAtTime = videoClips.some((c) => t >= c.startTime && t <= c.startTime + (c.duration || 0));
        if (drew) drawnFrames += 1;
        else if (hasVideoAtTime) missingFrames += 1;
        setExportProgress(Math.min(100, Math.round((frame / totalFrames) * 100)));
        const remainingMs = exportStartMs + (frame + 1) * step * 1000 - performance.now();
        if (remainingMs > 0) await sleep(remainingMs);
      }

      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      const blob = await recorded;

      if (cancelRef.current || blob.size === 0) {
        setIsExporting(false);
        setExportError(cancelRef.current ? 'Export cancelled.' : 'Recording produced an empty file.');
        return;
      }
      if (drawnFrames === 0) {
        setIsExporting(false);
        setExportError('Export failed: no decodable video frames were rendered.');
        return;
      }
      if (missingFrames > 0) {
        setExportWarning(`${missingFrames} frame${missingFrames === 1 ? '' : 's'} had no decodable video and were rendered black.`);
      }

      const url = URL.createObjectURL(blob);
      ownedUrlsRef.current.push(url);
      setExportedUrl(url);
      setExportedBlob(blob);
      setExportProgress(100);
      setIsExporting(false);
      setExportComplete(true);
    } catch (err) {
      try {
        if (recorder && recorder.state !== 'inactive') recorder.stop();
      } catch (error) { logIgnored('src/screens/VideoEditor/components/ExportModal.jsx:462')(error); /* noop */ }
      setIsExporting(false);
      setExportError(
        err?.name === 'SecurityError'
          ? 'Export failed: a remote clip is blocked by cross-origin (CORS) restrictions.'
          : (err?.message || 'Failed to export video.')
      );
    } finally {
      cleanupResources();
    }
  };

  const handleDownload = () => {
    if (!exportedUrl) return;
    const a = document.createElement('a');
    a.href = exportedUrl;
    a.download = `${(projectName || 'arvdoul_project').toLowerCase().replace(/[^a-z0-9]+/g, '_')}_rendered.webm`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleShareToFeed = () => {
    if (!exportedBlob) return;
    handedOffUrlRef.current = exportedUrl;
    const file = new File([exportedBlob], `${(projectName || 'arvdoul_project').toLowerCase().replace(/[^a-z0-9]+/g, '_')}.webm`, { type: 'video/webm' });
    onClose();
    const targetDraftId = draftId || null;
    const targetMediaId = mediaId || null;
    if (returnTo && returnTo !== '/create-post') {
      navigate(returnTo, {
        state: {
          prefillType: 'video',
          mediaType: 'video',
          videoFile: file,
          videoUrl: exportedUrl,
          title: projectName,
          duration: total,
          subType: 'spark',
          draftId: targetDraftId,
          mediaId: targetMediaId,
        },
      });
      return;
    }
    navigate('/create-post', {
      state: {
        mediaType: 'video',
        videoFile: file,
        videoUrl: exportedUrl,
        title: projectName,
        duration: total,
        subType: 'spark',
        prefillType: 'video',
        draftId: targetDraftId,
        mediaId: targetMediaId,
      },
    });
  };

  if (!isOpen) return null;

  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';

  return (
    <div
      ref={dialogRef}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isExporting) onClose?.();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 arv-media-overlay"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 15 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, y: 15 }}
        className={`w-full max-w-xl rounded-3xl arv-glass-f p-6 relative overflow-hidden ${
          isDark ? 'text-onmedia' : 'text-arv-ink'
        }`}
      >
        {/* Modal Header */}
        <div className={`flex items-center justify-between pb-4 border-b relative z-10 ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-arvdoul-gradient flex items-center justify-center text-onmedia shadow-sm shrink-0">
              <Film className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="export-modal-title" className={`text-base sm:text-lg font-bold tracking-wide truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                Export & Render Video
              </h2>
              <p className={`text-xs tabular-nums truncate ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                {projectName} • {Math.round(total)}s runtime • {videoClips.length} clip(s)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            aria-label="Close"
            className={`min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-colors shrink-0 disabled:opacity-40 ${focusRing} ${
              isDark ? 'bg-white/10 hover:bg-white/20 text-arv-ink-muted hover:text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink-secondary hover:text-arv-ink'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body Content */}
        <div className="py-5 space-y-4 relative z-10 max-h-[65vh] overflow-y-auto pr-0.5">
          {!isExporting && !exportComplete ? (
            <>
              {/* Resolution Options */}
              <div>
                <label className={`text-xs font-semibold uppercase tracking-wider block mb-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                  Target Resolution & Aspect Ratio
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {RESOLUTION_PRESETS.map((res) => {
                    const isSelected = selectedRes.id === res.id;
                    return (
                      <button
                        type="button"
                        key={res.id}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedRes(res)}
                        className={`min-h-[54px] p-2.5 rounded-2xl text-left transition-all border ${focusRing} ${
                          isSelected
                            ? isDark
                              ? 'bg-arvdoul-purple/25 border-arvdoul-purple text-onmedia ring-1 ring-arvdoul-purple/50 shadow-sm'
                              : 'bg-arvdoul-purple/10 border-arvdoul-purple text-arv-ink ring-1 ring-arvdoul-purple/40 shadow-sm'
                            : isDark
                              ? 'bg-white/5 hover:bg-white/10 border-white/10 text-arv-ink-muted'
                              : 'bg-arv-canvas-elevated hover:bg-[var(--arv-surface-hover)] border-arv-line text-arv-ink'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold">{res.label}</span>
                          <span className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded ${isDark ? 'bg-black/40 text-[var(--arv-brand-violet)]' : 'bg-arvdoul-purple/10 text-[var(--arv-brand-violet)]'}`}>
                            {res.aspect}
                          </span>
                        </div>
                        <div className={`text-[10px] mt-1 tabular-nums ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>{res.width}x{res.height}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Format & FPS */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={`text-xs font-semibold uppercase tracking-wider block mb-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                    Format
                  </label>
                  <div className={`flex items-center gap-1.5 p-1 rounded-xl border ${isDark ? 'bg-black/40 border-white/10' : 'bg-arv-surface-inset border-arv-line'}`}>
                    {['webm', 'mp4', 'gif'].map((f) => (
                      <button
                        type="button"
                        key={f}
                        aria-pressed={format === f}
                        onClick={() => setFormat(f)}
                        disabled={f !== 'webm'}
                        className={`flex-1 min-h-[44px] py-1.5 rounded-lg text-xs font-semibold uppercase transition-all ${focusRing} ${
                          format === f
                            ? 'bg-arvdoul-gradient text-onmedia shadow'
                            : isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                        } ${f !== 'webm' ? 'opacity-40 cursor-not-allowed' : ''}`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <p className={`text-[10px] mt-1 ${isDark ? 'text-arv-ink-secondary' : 'text-arv-ink-secondary'}`}>
                    Client renderer outputs WebM. MP4/GIF need the server ffmpeg pipeline.
                  </p>
                </div>

                <div>
                  <label className={`text-xs font-semibold uppercase tracking-wider block mb-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                    Frame Rate (FPS)
                  </label>
                  <div className={`flex items-center gap-1.5 p-1 rounded-xl border ${isDark ? 'bg-black/40 border-white/10' : 'bg-arv-surface-inset border-arv-line'}`}>
                    {[30, 24, 60].map((fps) => (
                      <button
                        type="button"
                        key={fps}
                        aria-pressed={frameRate === fps}
                        onClick={() => setFrameRate(fps)}
                        disabled={fps === 60}
                        className={`flex-1 min-h-[44px] py-1.5 rounded-lg text-xs font-semibold tabular-nums transition-all ${focusRing} ${
                          frameRate === fps
                            ? 'bg-arvdoul-gradient text-onmedia shadow'
                            : isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                        } ${fps === 60 ? 'opacity-40 cursor-not-allowed' : ''}`}
                      >
                        {fps} fps
                      </button>
                    ))}
                  </div>
                  <p className={`text-[10px] mt-1 ${isDark ? 'text-arv-ink-secondary' : 'text-arv-ink-secondary'}`}>60 fps is unreliable in browsers — 30/24 recommended.</p>
                </div>
              </div>

              {/* Quality Preset */}
              <div>
                <label className={`text-xs font-semibold uppercase tracking-wider block mb-2 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                  Encoding Quality
                </label>
                <div className="flex items-center gap-2">
                  {[
                    { id: 'ultra', label: 'Maximum', bitrate: '45 Mbps' },
                    { id: 'high', label: 'High', bitrate: '24 Mbps' },
                    { id: 'medium', label: 'Balanced', bitrate: '12 Mbps' },
                  ].map((q) => (
                    <button
                      type="button"
                      key={q.id}
                      aria-pressed={quality === q.id}
                      onClick={() => setQuality(q.id)}
                      className={`flex-1 min-h-[48px] p-2.5 rounded-xl text-left border text-xs transition-all ${focusRing} ${
                        quality === q.id
                          ? isDark
                            ? 'bg-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] border-[var(--arv-info)] text-onmedia'
                            : 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] border-[var(--arv-info)] text-[var(--arv-info)]'
                          : isDark
                            ? 'bg-white/5 border-white/5 text-arv-ink-muted hover:text-onmedia'
                            : 'bg-arv-canvas-elevated border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                      }`}
                    >
                      <div className="font-semibold">{q.label}</div>
                      <div className="text-[10px] text-arv-ink-muted tabular-nums">{q.bitrate}</div>
                    </button>
                  ))}
                </div>
              </div>

              {exportError && (
                <div role="alert" className="flex items-start gap-2 p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] text-xs">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{exportError}</span>
                </div>
              )}
            </>
          ) : isExporting ? (
            /* Progress Bar State — REAL frame-render progress */
            <div className="py-8 flex flex-col items-center justify-center space-y-4" aria-busy="true">
              <div className="relative w-24 h-24 flex items-center justify-center">
                <div className={`w-24 h-24 rounded-full border-4 border-t-arvdoul-purple animate-spin ${isDark ? 'border-white/10' : 'border-arv-line'}`} />
                <span className={`absolute text-lg font-mono tabular-nums font-bold ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  {exportProgress}%
                </span>
              </div>
              <div className="text-center">
                <div className={`text-sm font-bold tabular-nums ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  Rendering {totalFramesDisplay(total, frameRate)} frames…
                </div>
                <p className={`text-xs mt-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                  Drawing every frame to canvas and recording with MediaRecorder — this takes roughly the runtime of the video.
                </p>
              </div>

              <div
                className={`w-full h-2 rounded-full overflow-hidden ${isDark ? 'bg-white/10' : 'bg-arv-surface-secondary'}`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={exportProgress}
                aria-label="Export progress"
              >
                <div
                  className="h-full bg-arvdoul-gradient transition-all duration-200"
                  style={{ width: `${exportProgress}%` }}
                />
              </div>
              <div className="sr-only" aria-live="polite">Rendering {exportProgress}% of {totalFramesDisplay(total, frameRate)} frames</div>
              <button
                type="button"
                onClick={() => { cancelRef.current = true; }}
                className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold underline ${focusRing} ${isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'}`}
              >
                Cancel render
              </button>
            </div>
          ) : (
            /* Export Completed State — real file */
            <div className="py-6 flex flex-col items-center justify-center space-y-4">
              <div className="w-16 h-16 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] text-[var(--arv-success)] border border-[color-mix(in_srgb,var(--arv-success)_40%,transparent)] flex items-center justify-center shadow-lg shadow-[color-mix(in_srgb,var(--arv-success)_30%,transparent)]">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div className="text-center">
                <h3 className={`text-lg font-bold ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>Export Ready!</h3>
                <p className={`text-xs mt-1 tabular-nums ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'}`}>
                  {exportedBlob ? `${(exportedBlob.size / 1024 / 1024).toFixed(1)} MB WebM — rendered from your actual clips.` : 'Rendered from your actual clips.'}
                </p>
                {exportWarning && (
                  <p className="text-xs mt-2 text-[var(--arv-warning)]" role="status">{exportWarning}</p>
                )}
              </div>

              <div className="w-full grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={handleDownload}
                  className={`min-h-[44px] flex items-center justify-center gap-2 py-3 px-4 rounded-2xl font-semibold text-xs transition-colors ${focusRing} ${
                    isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
                  }`}
                >
                  <Download className="w-4 h-4" />
                  <span>Download File</span>
                </button>

                <button
                  type="button"
                  onClick={handleShareToFeed}
                  className={`min-h-[44px] flex items-center justify-center gap-2 py-3 px-4 rounded-2xl bg-arvdoul-gradient hover:opacity-95 text-onmedia font-semibold text-xs shadow-sm transition-all ${focusRing}`}
                >
                  <Share2 className="w-4 h-4" />
                  <span>{returnTo ? 'Use in Post' : 'Post to Feed'}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        {!isExporting && !exportComplete && (
          <div className={`pt-4 border-t flex items-center justify-between relative z-10 ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
            <button
              type="button"
              onClick={onClose}
              className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold ${focusRing} ${isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'}`}
            >
              Cancel
            </button>

            <button
              type="button"
              onClick={handleStartExport}
              className={`min-h-[44px] flex items-center gap-2 px-6 py-2.5 rounded-full bg-arvdoul-gradient hover:opacity-95 text-onmedia text-xs font-bold shadow-sm active:scale-95 transition-all ${focusRing}`}
            >
              <HardDrive className="w-4 h-4" />
              <span>Start Render</span>
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}

function totalFramesDisplay(total, fps) {
  return Math.max(1, Math.round(total * fps)).toLocaleString();
}

ExportModal.propTypes = {
  isOpen: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  projectName: PropTypes.string,
  duration: PropTypes.number,
  currentResolution: PropTypes.object,
  tracks: PropTypes.array,
  filterId: PropTypes.string,
  adjustments: PropTypes.object,
  activeEffect: PropTypes.string,
  stabilizeMode: PropTypes.string,
  isMuted: PropTypes.bool,
  volume: PropTypes.number,
  returnTo: PropTypes.string,
  draftId: PropTypes.string,
  mediaId: PropTypes.string,
};
