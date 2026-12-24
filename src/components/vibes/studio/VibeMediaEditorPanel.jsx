// src/components/vibes/studio/VibeMediaEditorPanel.jsx
//
// Part 1 Studio Editing Controls:
//   - Image editing: Aspect Crop (original, 9:16, 4:5, 1:1), Rotate 90°,
//     Brightness, Contrast, Fit vs Fill mode, Reset, + non-destructive Canvas export helper
//   - Video editing: Duration cap <= 60s, Trim Start/End controls, Mute audio toggle,
//     Cover frame selector

import { logIgnored } from '../../../utils/logIgnored.js';
import { RotateCw, Maximize2, Minimize2, VolumeX, Volume2, RotateCcw, X, Scissors } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { VIBE_LIMITS } from '../../../config/vibeContracts.js';

const ASPECT_OPTIONS = [
  { id: 'original', label: 'Original' },
  { id: '9:16', label: '9:16' },
  { id: '4:5', label: '4:5' },
  { id: '1:1', label: '1:1' },
];

const ASPECT_RATIO_NUMBERS = {
  '9:16': 9 / 16,
  '4:5': 4 / 5,
  '1:1': 1,
};

/**
 * Bakes rotation, aspect crop, brightness, and contrast into a clean File
 * right before publish so feed thumbnails & archives match Studio output.
 */
export async function bakeEditedImageFile(sourceFile, sourceUrl, edits = {}) {
  if (!sourceFile || !sourceUrl) return sourceFile;
  const rotation = Number(edits.rotation || 0) % 360;
  const brightness = Number(edits.brightness ?? 100);
  const contrast = Number(edits.contrast ?? 100);
  const aspectRatio = edits.aspectRatio || 'original';

  const hasPixelEdits =
    rotation !== 0 || brightness !== 100 || contrast !== 100 || aspectRatio !== 'original';
  if (!hasPixelEdits) return sourceFile;

  return new Promise((resolve, reject) => {
    let settled = false;
    let tempObjectUrl = null;
    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      if (tempObjectUrl) {
        try { URL.revokeObjectURL(tempObjectUrl); } catch (error) { logIgnored('src/components/vibes/studio/VibeMediaEditorPanel.jsx:50')(error); /* noop */ }
      }
    };
    const finish = (fileOut) => {
      if (settled) return;
      cleanup();
      resolve(fileOut);
    };
    const fail = (error) => {
      if (settled) return;
      cleanup();
      reject(error);
    };
    // The caller resets the edit metadata after a successful bake. Resolving
    // the untouched source on a timeout would publish the unedited image while
    // the payload claimed the crop/rotation had been applied.
    const timer = setTimeout(() => fail(new Error('Image processing timed out. Try a smaller image or publish without edits.')), 12000);

    const drawAndExport = (img) => {
      try {
        const rad = (rotation * Math.PI) / 180;
        const rot90 = Math.abs(rotation) === 90 || Math.abs(rotation) === 270;
        const rotatedW = rot90 ? img.naturalHeight : img.naturalWidth;
        const rotatedH = rot90 ? img.naturalWidth : img.naturalHeight;

        let cropW = rotatedW;
        let cropH = rotatedH;
        const targetRatio = ASPECT_RATIO_NUMBERS[aspectRatio];
        if (targetRatio && rotatedW > 0 && rotatedH > 0) {
          const currentRatio = rotatedW / rotatedH;
          if (currentRatio > targetRatio) {
            cropW = Math.round(rotatedH * targetRatio);
          } else if (currentRatio < targetRatio) {
            cropH = Math.round(rotatedW / targetRatio);
          }
        }

        const scaleDown = Math.min(1, 1440 / Math.max(cropW, cropH, 1));
        const outW = Math.max(1, Math.round(cropW * scaleDown));
        const outH = Math.max(1, Math.round(cropH * scaleDown));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          fail(new Error('Could not apply the image edits. Try publishing without edits.'));
          return;
        }

        const supportsCanvasFilter = typeof ctx.filter !== 'undefined';
        if (supportsCanvasFilter) {
          ctx.filter = `brightness(${brightness}%) contrast(${contrast}%)`;
        }
        ctx.save();
        ctx.translate(outW / 2, outH / 2);
        ctx.rotate(rad);
        ctx.drawImage(
          img,
          -(img.naturalWidth * scaleDown) / 2,
          -(img.naturalHeight * scaleDown) / 2,
          img.naturalWidth * scaleDown,
          img.naturalHeight * scaleDown
        );
        ctx.restore();

        if (!supportsCanvasFilter && (brightness !== 100 || contrast !== 100)) {
          const imageData = ctx.getImageData(0, 0, outW, outH);
          const data = imageData.data;
          const bFactor = brightness / 100;
          const cFactor = contrast / 100;
          for (let i = 0; i < data.length; i += 4) {
            let r = data[i] * bFactor;
            let g = data[i + 1] * bFactor;
            let b = data[i + 2] * bFactor;
            r = (r - 128) * cFactor + 128;
            g = (g - 128) * cFactor + 128;
            b = (b - 128) * cFactor + 128;
            data[i] = Math.max(0, Math.min(255, r));
            data[i + 1] = Math.max(0, Math.min(255, g));
            data[i + 2] = Math.max(0, Math.min(255, b));
          }
          ctx.putImageData(imageData, 0, 0);
        }

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              fail(new Error('Could not apply the image edits. Try publishing without edits.'));
              return;
            }
            finish(new File([blob], sourceFile.name || `vibe-${Date.now()}.jpg`, { type: 'image/jpeg' }));
          },
          'image/jpeg',
          0.92
        );
      } catch {
        fail(new Error('Could not apply the image edits. Try publishing without edits.'));
      }
    };

    const img = new Image();
    const isHttp = /^https?:/i.test(String(sourceUrl));
    if (isHttp) img.crossOrigin = 'anonymous';
    img.onload = () => drawAndExport(img);
    img.onerror = async () => {
      if (sourceFile instanceof File || sourceFile instanceof Blob) {
        tempObjectUrl = URL.createObjectURL(sourceFile);
        const fileImg = new Image();
        fileImg.onload = () => drawAndExport(fileImg);
        fileImg.onerror = () => fail(new Error('Could not apply the image edits. Try publishing without edits.'));
        fileImg.src = tempObjectUrl;
        return;
      }
      if (isHttp) {
        try {
          const res = await fetch(sourceUrl, { mode: 'cors', cache: 'no-store' });
          if (res.ok) {
            const blob = await res.blob();
            tempObjectUrl = URL.createObjectURL(blob);
            const fetchImg = new Image();
            fetchImg.onload = () => drawAndExport(fetchImg);
            fetchImg.onerror = () => fail(new Error('Could not apply the image edits. Try publishing without edits.'));
            fetchImg.src = tempObjectUrl;
            return;
          }
        } catch (error) { logIgnored('src/components/vibes/studio/VibeMediaEditorPanel.jsx:164')(error); /* fall through */ }
      }
      fail(new Error('Could not apply the image edits. Try publishing without edits.'));
    };
    img.src = sourceUrl;
  });
}

export default function VibeMediaEditorPanel({
  mediaType,
  mediaEdits,
  nativeDuration = 15,
  onChangeEdits,
  onResetEdits,
  onCaptureVideoCover,
  onClose,
}) {
  const edits = mediaEdits || {};
  const rotation = Number(edits.rotation || 0);
  const brightness = Number(edits.brightness ?? 100);
  const contrast = Number(edits.contrast ?? 100);
  const fitMode = edits.fitMode === 'cover' ? 'cover' : 'contain';
  const aspectRatio = edits.aspectRatio || 'original';

  const maxClipEnd = Math.max(1, Math.min(nativeDuration || 15, VIBE_LIMITS.VIDEO_MAX_DURATION_SEC));
  const trimStart = Math.max(0, Math.min(Number(edits.trimStart ?? 0), maxClipEnd - 1));
  const trimEnd = Math.max(trimStart + 1, Math.min(Number(edits.trimEnd ?? maxClipEnd), maxClipEnd));

  return (
    <div className="p-4 rounded-2xl bg-[color-mix(in_srgb,var(--arv-canvas)_90%,transparent)] backdrop-blur border border-white/20 text-onmedia shadow-2xl space-y-3.5 max-h-[60vh] overflow-y-auto">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Scissors className="w-4 h-4 text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]" aria-hidden="true" />
          <span className="text-xs font-bold uppercase tracking-wider text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">
            {mediaType === 'video' ? 'Video Trim & Frame' : 'Adjust & Crop'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onResetEdits}
            aria-label="Reset edits"
            className="min-h-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close media editor"
            className="w-11 h-11 rounded-xl hover:bg-white/10 flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Fit vs Fill toggle for both images and videos */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Frame Mode</span>
        <div className="flex gap-1.5">
          <button
            type="button"
            aria-pressed={fitMode === 'contain'}
            onClick={() => onChangeEdits({ fitMode: 'contain' })}
            className={cn(
              'min-h-[44px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              fitMode === 'contain' ? 'border-white bg-white/20 text-onmedia' : 'border-white/15 bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]'
            )}
          >
            <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Fit</span>
          </button>
          <button
            type="button"
            aria-pressed={fitMode === 'cover'}
            onClick={() => onChangeEdits({ fitMode: 'cover' })}
            className={cn(
              'min-h-[44px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              fitMode === 'cover' ? 'border-white bg-white/20 text-onmedia' : 'border-white/15 bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]'
            )}
          >
            <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Fill</span>
          </button>
        </div>
      </div>

      {mediaType === 'image' && (
        <>
          {/* Aspect Ratio Crop */}
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] block">Aspect Ratio</span>
            <div className="grid grid-cols-4 gap-1.5">
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  type="button"
                  key={opt.id}
                  aria-pressed={aspectRatio === opt.id}
                  onClick={() => onChangeEdits({ aspectRatio: opt.id })}
                  className={cn(
                    'min-h-[44px] rounded-xl text-xs font-bold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                    aspectRatio === opt.id
                      ? 'text-onmedia border-white/50'
                      : 'bg-white/5 border-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/10'
                  )}
                  style={aspectRatio === opt.id ? { background: BRAND_GRADIENT } : undefined}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Rotate 90 */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)] tabular-nums">Orientation ({rotation}°)</span>
            <button
              type="button"
              onClick={() => onChangeEdits({ rotation: (rotation + 90) % 360 })}
              className="min-h-[44px] px-3.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Rotate 90°</span>
            </button>
          </div>

          {/* Brightness */}
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Brightness</span>
              <span className="font-mono tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">{brightness}%</span>
            </div>
            <input
              type="range"
              min="50"
              max="150"
              value={brightness}
              onChange={(e) => onChangeEdits({ brightness: Number(e.target.value) })}
              className="w-full accent-arvdoul-purple cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            />
          </label>

          {/* Contrast */}
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Contrast</span>
              <span className="font-mono tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">{contrast}%</span>
            </div>
            <input
              type="range"
              min="50"
              max="150"
              value={contrast}
              onChange={(e) => onChangeEdits({ contrast: Number(e.target.value) })}
              className="w-full accent-arvdoul-purple cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            />
          </label>
        </>
      )}

      {mediaType === 'video' && (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Video Audio</span>
            <button
              type="button"
              aria-pressed={Boolean(edits.muted)}
              onClick={() => onChangeEdits({ muted: !edits.muted })}
              className={cn(
                'min-h-[44px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 border cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                edits.muted ? 'bg-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] border-[color-mix(in_srgb,var(--arv-error)_50%,transparent)] text-[var(--arv-error)]' : 'bg-white/10 border-white/15 text-onmedia'
              )}
            >
              {edits.muted ? <VolumeX className="w-3.5 h-3.5" aria-hidden="true" /> : <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />}
              <span>{edits.muted ? 'Muted' : 'Sound On'}</span>
            </button>
          </div>

          <label className="block space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Trim Start</span>
              <span className="font-mono tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">{trimStart.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min="0"
              max={Math.max(0, trimEnd - 1)}
              step="0.5"
              value={trimStart}
              onChange={(e) => {
                const nextStart = Number(e.target.value);
                const cappedEnd = Math.min(trimEnd, nextStart + VIBE_LIMITS.VIDEO_MAX_DURATION_SEC);
                onChangeEdits({ trimStart: nextStart, trimEnd: Math.max(nextStart + 1, cappedEnd) });
              }}
              className="w-full accent-arvdoul-purple cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[color-mix(in_srgb,var(--arv-text-on-media)_80%,transparent)]">Trim End (max {VIBE_LIMITS.VIDEO_MAX_DURATION_SEC}s)</span>
              <span className="font-mono tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">{trimEnd.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              min={trimStart + 1}
              max={Math.min(nativeDuration || maxClipEnd, trimStart + VIBE_LIMITS.VIDEO_MAX_DURATION_SEC)}
              step="0.5"
              value={trimEnd}
              onChange={(e) => onChangeEdits({ trimEnd: Number(e.target.value) })}
              className="w-full accent-arvdoul-purple cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            />
          </label>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] tabular-nums text-[color-mix(in_srgb,var(--arv-text-on-media)_70%,transparent)]">
              Clip duration: {(trimEnd - trimStart).toFixed(1)}s
            </span>
            {onCaptureVideoCover && (
              <button
                type="button"
                onClick={() => onCaptureVideoCover(trimStart)}
                className="min-h-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-[11px] font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                Use Current Frame as Cover
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
