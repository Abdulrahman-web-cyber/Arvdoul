// src/components/Shared/Collage.jsx

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import { useState, useRef, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { Grid, Columns, Layout, Download, X, Sparkles, Image as ImageIcon, Plus, ArrowLeftRight } from "lucide-react";
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT, tokens } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { isSupportedImageFile, normalizeImageFile } from '../../utils/imageUploadUtils.js';
import { useSuppressBottomNav } from '../../context/LayoutChromeContext.jsx';

export const COLLAGE_LAYOUTS = [
  { id: 'grid-2', count: 2, label: 'Split Vertical', icon: Columns },
  { id: 'stack-2', count: 2, label: 'Split Horizontal', icon: Layout },
  { id: 'hero-3', count: 3, label: '1 Large + 2 Small', icon: Layout },
  { id: 'cols-3', count: 3, label: '3 Columns', icon: Columns },
  { id: 'grid-4', count: 4, label: '2x2 Grid', icon: Grid },
  { id: 'strip-4', count: 4, label: '1 Top + 3 Bottom', icon: Layout },
  { id: 'grid-6', count: 6, label: '2x3 Gallery', icon: Grid },
];

export const ASPECT_RATIOS = [
  { id: '1:1', label: '1:1 Square', ratio: 1 },
  { id: '4:5', label: '4:5 Social', ratio: 4 / 5 },
  { id: '16:9', label: '16:9 Wide', ratio: 16 / 9 },
  { id: '9:16', label: '9:16 Story', ratio: 9 / 16 },
];

export const BACKGROUND_COLORS = [
  { id: 'dark', color: 'var(--arv-canvas)', label: 'Deep Blue' },
  { id: 'black', color: '#000000', label: 'Black' },
  { id: 'white', color: '#FFFFFF', label: 'Pure White' },
  { id: 'slate', color: '#1E293B', label: 'Slate' },
  { id: 'purple', color: tokens.color.brand.violet, label: 'Arvdoul Purple' },
  { id: 'gradient', color: `linear-gradient(135deg, ${tokens.color.brand.violet}, ${tokens.color.brand.blue})`, label: 'DNA Gradient' },
];

export default function Collage({
  images = [],
  onSave,
  onClose,
  isDark = true,
}) {
  useSuppressBottomNav(true);
  const ownedUrlsRef = useRef([]);
  const [selectedImages, setSelectedImages] = useState(() => {
    return (images || []).slice(0, 6).map((img, idx) => {
      if (typeof img === 'string') {
        return { id: `img-${idx}`, url: img, file: null };
      }
      const fileObj = (img?.file instanceof File || img?.file instanceof Blob) ? img.file : null;
      let url = img?.url || img?.preview || img?.thumbnail || '';
      if (!url && fileObj && fileObj.size > 0) {
        url = URL.createObjectURL(fileObj);
        ownedUrlsRef.current.push(url);
      }
      return {
        id: img?.id || `img-${idx}`,
        url,
        file: fileObj,
      };
    }).filter((i) => i.url);
  });

  const [activeLayout, setActiveLayout] = useState('grid-4');
  const [spacing, setSpacing] = useState(8);
  const [radius, setRadius] = useState(12);
  const [aspectRatio, setAspectRatio] = useState('1:1');
  const [bgColor, setBgColor] = useState(BACKGROUND_COLORS[0].color);
  const [isExporting, setIsExporting] = useState(false);
  const canvasRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    return () => {
      ownedUrlsRef.current.forEach((url) => {
        try { URL.revokeObjectURL(url); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:79')(error); /* noop */ }
      });
      ownedUrlsRef.current = [];
    };
  }, []);

  // Auto-adapt layout to number of images
  useEffect(() => {
    const len = selectedImages.length;
    if (len === 2) setActiveLayout('grid-2');
    else if (len === 3) setActiveLayout('hero-3');
    else if (len >= 4 && len <= 5) setActiveLayout('grid-4');
    else if (len >= 6) setActiveLayout('grid-6');
  }, [selectedImages.length]);

  // Add more images
  const handleAddImage = (e) => {
    const picked = Array.from(e.target.files || []);
    const files = picked
      .filter((f) => isSupportedImageFile(f))
      .map((f) => normalizeImageFile(f));
    if (files.length < picked.length) {
      toast.error('Some files were skipped — use JPEG, PNG, WebP, GIF, HEIC or AVIF images.');
    }
    if (!files.length) {
      e.target.value = '';
      return;
    }
    const availableSlots = 6 - selectedImages.length;
    if (availableSlots <= 0) {
      toast.info('Maximum 6 images in a single collage');
      e.target.value = '';
      return;
    }

    const newItems = files.slice(0, availableSlots).map((file, idx) => {
      const url = URL.createObjectURL(file);
      ownedUrlsRef.current.push(url);
      return {
        id: `new-${Date.now()}-${idx}`,
        url,
        file,
      };
    });

    setSelectedImages((prev) => [...prev, ...newItems]);
    e.target.value = '';
  };

  const handleRemoveImage = (id) => {
    setSelectedImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.url && ownedUrlsRef.current.includes(target.url)) {
        try { URL.revokeObjectURL(target.url); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:128')(error); /* noop */ }
        ownedUrlsRef.current = ownedUrlsRef.current.filter((u) => u !== target.url);
      }
      return prev.filter((i) => i.id !== id);
    });
  };

  const handleSwap = (i, j) => {
    setSelectedImages((prev) => {
      const arr = [...prev];
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
      return arr;
    });
  };

  // Render to Canvas for High-Resolution Export
  const renderCollageToCanvas = useCallback(async () => {
    if (!canvasRef.current || selectedImages.length === 0) return null;

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const baseWidth = 1600;
    const ratioObj = ASPECT_RATIOS.find((r) => r.id === aspectRatio) || ASPECT_RATIOS[0];
    const baseHeight = Math.round(baseWidth / ratioObj.ratio);

    canvas.width = baseWidth;
    canvas.height = baseHeight;

    // Background
    if (bgColor.startsWith('linear-gradient')) {
      const grad = ctx.createLinearGradient(0, 0, baseWidth, baseHeight);
      grad.addColorStop(0, tokens.color.brand.violet);
      grad.addColorStop(0.5, tokens.color.brand.indigo);
      grad.addColorStop(1, tokens.color.brand.cyan);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = bgColor;
    }
    ctx.fillRect(0, 0, baseWidth, baseHeight);

    // Preload HTMLImages safely (avoid crossOrigin on blob/data URLs and recover from cache-poisoned HTTP CORS)
    const loadCollageSource = async (item) => {
      const decodeUrl = (src, withCors) =>
        new Promise((resolve) => {
          const img = new Image();
          if (withCors) img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = src;
        });

      if (item.file) {
        const localUrl = URL.createObjectURL(item.file);
        try {
          const loaded = await decodeUrl(localUrl, false);
          if (loaded) return loaded;
        } finally {
          try { URL.revokeObjectURL(localUrl); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:189')(error); /* noop */ }
        }
      }

      const rawUrl = String(item.url || '').trim();
      if (!rawUrl) return null;
      const isHttp = /^https?:/i.test(rawUrl);
      const direct = await decodeUrl(rawUrl, isHttp);
      if (direct) return direct;

      if (isHttp) {
        const bustedUrl = (() => {
          try {
            const u = new URL(rawUrl, window.location.href);
            u.searchParams.set('_arv_cb', String(Date.now()));
            return u.toString();
          } catch {
            return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}_arv_cb=${Date.now()}`;
          }
        })();
        for (const fetchUrl of [rawUrl, bustedUrl]) {
          try {
            const res = await fetch(fetchUrl, { mode: 'cors', cache: 'no-store' });
            if (res.ok) {
              const blob = await res.blob();
              const fallbackUrl = URL.createObjectURL(blob);
              try {
                const decoded = await decodeUrl(fallbackUrl, false);
                if (decoded) return decoded;
              } finally {
                try { URL.revokeObjectURL(fallbackUrl); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:219')(error); /* noop */ }
              }
            }
          } catch (error) { logIgnored('src/components/Shared/Collage.jsx:222')(error);
            /* try next candidate */
          }
        }
      }
      return null;
    };

    const loadedImages = await Promise.all(selectedImages.map(loadCollageSource));
    if (loadedImages.some((img) => !img)) {
      throw new Error('Unable to load one or more selected photos for the collage');
    }

    const pad = Math.round((spacing / 100) * baseWidth * 0.1);
    const cornerRadius = Math.round((radius / 100) * baseWidth * 0.08);

    const count = Math.min(selectedImages.length, 6);

    const drawRoundedImage = (img, x, y, w, h) => {
      if (!img) return;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x + cornerRadius, y);
      ctx.arcTo(x + w, y, x + w, y + h, cornerRadius);
      ctx.arcTo(x + w, y + h, x, y + h, cornerRadius);
      ctx.arcTo(x, y + h, x, y, cornerRadius);
      ctx.arcTo(x, y, x + w, y, cornerRadius);
      ctx.closePath();
      ctx.clip();

      // Cover scaling
      const imgRatio = img.width / img.height;
      const slotRatio = w / h;
      let sx, sy, sw, sh;
      if (imgRatio > slotRatio) {
        sh = img.height;
        sw = img.height * slotRatio;
        sx = (img.width - sw) / 2;
        sy = 0;
      } else {
        sw = img.width;
        sh = img.width / slotRatio;
        sx = 0;
        sy = (img.height - sh) / 2;
      }
      ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
      ctx.restore();
    };

    if (activeLayout === 'grid-2' || count === 2) {
      const w = (baseWidth - pad * 3) / 2;
      const h = baseHeight - pad * 2;
      drawRoundedImage(loadedImages[0], pad, pad, w, h);
      drawRoundedImage(loadedImages[1], pad * 2 + w, pad, w, h);
    } else if (activeLayout === 'stack-2') {
      const w = baseWidth - pad * 2;
      const h = (baseHeight - pad * 3) / 2;
      drawRoundedImage(loadedImages[0], pad, pad, w, h);
      drawRoundedImage(loadedImages[1], pad, pad * 2 + h, w, h);
    } else if (activeLayout === 'hero-3' || count === 3) {
      const halfW = (baseWidth - pad * 3) / 2;
      const halfH = (baseHeight - pad * 3) / 2;
      drawRoundedImage(loadedImages[0], pad, pad, halfW, baseHeight - pad * 2);
      drawRoundedImage(loadedImages[1], pad * 2 + halfW, pad, halfW, halfH);
      drawRoundedImage(loadedImages[2], pad * 2 + halfW, pad * 2 + halfH, halfW, halfH);
    } else if (activeLayout === 'cols-3') {
      const colW = (baseWidth - pad * 4) / 3;
      const h = baseHeight - pad * 2;
      drawRoundedImage(loadedImages[0], pad, pad, colW, h);
      drawRoundedImage(loadedImages[1], pad * 2 + colW, pad, colW, h);
      drawRoundedImage(loadedImages[2], pad * 3 + colW * 2, pad, colW, h);
    } else if (activeLayout === 'strip-4') {
      const topH = (baseHeight - pad * 3) * 0.6;
      const botH = (baseHeight - pad * 3) * 0.4;
      const botW = (baseWidth - pad * 4) / 3;
      drawRoundedImage(loadedImages[0], pad, pad, baseWidth - pad * 2, topH);
      drawRoundedImage(loadedImages[1], pad, pad * 2 + topH, botW, botH);
      drawRoundedImage(loadedImages[2], pad * 2 + botW, pad * 2 + topH, botW, botH);
      drawRoundedImage(loadedImages[3], pad * 3 + botW * 2, pad * 2 + topH, botW, botH);
    } else if (activeLayout === 'grid-6') {
      const colW = (baseWidth - pad * 4) / 3;
      const rowH = (baseHeight - pad * 3) / 2;
      for (let i = 0; i < Math.min(6, count); i++) {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = pad + col * (colW + pad);
        const y = pad + row * (rowH + pad);
        drawRoundedImage(loadedImages[i], x, y, colW, rowH);
      }
    } else {
      // Default: 2x2 Grid
      const cellW = (baseWidth - pad * 3) / 2;
      const cellH = (baseHeight - pad * 3) / 2;
      drawRoundedImage(loadedImages[0], pad, pad, cellW, cellH);
      drawRoundedImage(loadedImages[1], pad * 2 + cellW, pad, cellW, cellH);
      drawRoundedImage(loadedImages[2], pad, pad * 2 + cellH, cellW, cellH);
      drawRoundedImage(loadedImages[3], pad * 2 + cellW, pad * 2 + cellH, cellW, cellH);
    }

    return canvas;
  }, [selectedImages, activeLayout, spacing, radius, aspectRatio, bgColor]);

  const handleExport = async (saveDirectlyToPost = true) => {
    if (selectedImages.length < 2) {
      toast.error('Add at least 2 images to create a collage');
      return;
    }

    setIsExporting(true);
    toast.loading('Composing high-resolution collage...', { id: 'collage_export' });

    try {
      const canvas = await renderCollageToCanvas();
      if (!canvas) throw new Error('Canvas render failed');

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
      if (!blob) {
        toast.error('Failed to create collage image', { id: 'collage_export' });
        setIsExporting(false);
        return;
      }

      const exportUrl = URL.createObjectURL(blob);
      const file = new File([blob], `collage_${Date.now()}.jpg`, { type: 'image/jpeg' });

      if (saveDirectlyToPost && onSave) {
        const accepted = await onSave({ file, blob, url: exportUrl });
        if (accepted === false) {
          URL.revokeObjectURL(exportUrl);
          setIsExporting(false);
          return;
        }
        toast.success('Collage added to your post', { id: 'collage_export' });
        setIsExporting(false);
        setTimeout(() => {
          try { URL.revokeObjectURL(exportUrl); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:353')(error); /* noop */ }
        }, 30000);
      } else {
        // Download to device
        const a = document.createElement('a');
        a.href = exportUrl;
        a.download = `arvdoul_collage_${Date.now()}.jpg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast.success('Collage downloaded', { id: 'collage_export' });
        setIsExporting(false);
        setTimeout(() => {
          try { URL.revokeObjectURL(exportUrl); } catch (error) { logIgnored('src/components/Shared/Collage.jsx:364')(error); /* noop */ }
        }, 30000);
      }
    } catch (err) {
      __log.error('Collage export error:', err);
      toast.error(err?.message || 'Error generating collage', { id: 'collage_export' });
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur">
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className={cn(
          "w-full max-w-4xl max-h-[92vh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden relative",
          isDark ? "bg-arv-canvas border-white/10 text-onmedia" : "bg-white border-arv-line text-arv-ink"
        )}
      >
        {/* Hidden Export Canvas */}
        <canvas ref={canvasRef} className="hidden" />

        {/* Modal Header */}
        <div className={cn('flex items-center justify-between px-6 py-4 border-b shrink-0', isDark ? 'border-white/10' : 'border-arv-line')}>
          <div className="flex items-center gap-2.5">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center text-onmedia shadow-lg"
              style={{ background: BRAND_GRADIENT }}
            >
              <Grid className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold">Photo Collage Studio</h2>
              <p className={cn('text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>Combine up to 6 photos with creative grid styles</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={cn('min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition', isDark ? 'text-arv-ink-muted hover:text-onmedia hover:bg-white/10' : 'text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Workspace */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Preview Canvas Area */}
          <div className={cn('flex-1 p-4 sm:p-6 flex items-center justify-center overflow-auto relative', isDark ? 'bg-black/40' : 'bg-arv-surface-inset')}>
            <div
              className="relative shadow-2xl transition-all duration-300 overflow-hidden flex items-center justify-center max-w-full max-h-[50vh] md:max-h-[65vh]"
              style={{
                aspectRatio: (ASPECT_RATIOS.find((r) => r.id === aspectRatio) || ASPECT_RATIOS[0]).ratio,
                background: bgColor,
                padding: `${spacing}px`,
                width: '100%',
                maxWidth: '480px',
              }}
            >
              {selectedImages.length === 0 ? (
                <div className="text-center p-8">
                  <ImageIcon className="w-12 h-12 text-arv-ink-secondary mx-auto mb-2" />
                  <p className="text-sm font-semibold text-arv-ink-muted">Add photos to start your collage</p>
                </div>
              ) : (
                <div
                  className="w-full h-full grid"
                  style={{
                    gap: `${spacing}px`,
                    gridTemplateColumns:
                      activeLayout === 'grid-2'
                        ? 'repeat(2, 1fr)'
                        : activeLayout === 'stack-2'
                        ? '1fr'
                        : activeLayout === 'cols-3'
                        ? 'repeat(3, 1fr)'
                        : activeLayout === 'hero-3'
                        ? '1fr 1fr'
                        : activeLayout === 'grid-6'
                        ? 'repeat(3, 1fr)'
                        : 'repeat(2, 1fr)',
                    gridTemplateRows:
                      activeLayout === 'stack-2'
                        ? 'repeat(2, 1fr)'
                        : activeLayout === 'grid-6'
                        ? 'repeat(2, 1fr)'
                        : activeLayout === 'grid-4'
                        ? 'repeat(2, 1fr)'
                        : '1fr',
                  }}
                >
                  {selectedImages.map((img, idx) => (
                    <div
                      key={img.id}
                      className={cn(
                        "relative overflow-hidden group shadow-md",
                        activeLayout === 'hero-3' && idx === 0 ? "row-span-2" : ""
                      )}
                      style={{ borderRadius: `${radius}px` }}
                    >
                      <LazyImage
                        src={img.url}
                        alt={`Collage photo ${idx + 1}`}
                        className="w-full h-full object-cover select-none"
                      />

                      {/* Hover Overlay Controls */}
                      <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center justify-center gap-2">
                        {idx > 0 && (
                          <button
                            type="button"
                            onClick={() => handleSwap(idx, idx - 1)}
                            className="p-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-onmedia"
                            aria-label={`Swap photo ${idx + 1} left`}
                            title="Swap Left"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRemoveImage(img.id)}
                          className="p-1.5 rounded-lg bg-[color-mix(in_srgb,var(--arv-error)_80%,transparent)] hover:bg-[var(--arv-error)] text-onmedia"
                          aria-label={`Remove photo ${idx + 1}`}
                          title="Remove Photo"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Controls Sidebar */}
          <div className={cn('w-full md:w-80 border-t md:border-t-0 md:border-l p-4 sm:p-5 space-y-4 overflow-y-auto shrink-0', isDark ? 'border-white/10' : 'border-arv-line bg-white')}>
            {/* Image Thumbnails & Add */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className={cn('text-xs font-bold uppercase tracking-wider', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                  Photos ({selectedImages.length}/6)
                </label>
                {selectedImages.length < 6 && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs text-arvdoul-purple hover:opacity-80 font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  aria-label="Add photos to collage"
                  className="hidden"
                  onChange={handleAddImage}
                />
              </div>

              <div className="grid grid-cols-4 gap-2">
                {selectedImages.map((img, idx) => (
                  <div key={img.id} className={cn('relative aspect-square rounded-xl overflow-hidden border group', isDark ? 'border-white/10' : 'border-arv-line')}>
                    <LazyImage src={img.url} alt={`Collage thumbnail ${idx + 1}`} className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(img.id)}
                      aria-label={`Remove thumbnail ${idx + 1}`}
                      className="absolute top-1 right-1 p-1 rounded-full bg-black/65 text-onmedia opacity-90 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition after:content-[''] after:absolute after:-inset-2"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Layout Presets */}
            <div>
              <label className={cn('text-xs font-bold uppercase tracking-wider block mb-2', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                Layout Arrangement
              </label>
              <div className="grid grid-cols-2 gap-2">
                {COLLAGE_LAYOUTS.map((layout) => {
                  const Icon = layout.icon;
                  return (
                    <button
                      type="button"
                      key={layout.id}
                      onClick={() => setActiveLayout(layout.id)}
                      className={cn(
                        "p-2 rounded-xl text-left border text-xs flex items-center gap-2 transition",
                        activeLayout === layout.id
                          ? isDark
                            ? "bg-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] border-[var(--arv-brand-violet)] text-onmedia"
                            : "bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] text-[var(--arv-brand-violet)] font-semibold"
                          : isDark
                          ? "bg-white/5 border-white/5 text-arv-ink-muted hover:text-onmedia"
                          : "bg-arv-canvas-elevated border-arv-line text-arv-ink hover:bg-[var(--arv-surface-hover)]"
                      )}
                    >
                      <Icon className="w-4 h-4 text-arvdoul-purple shrink-0" />
                      <span className="truncate">{layout.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Aspect Ratio */}
            <div>
              <label className={cn('text-xs font-bold uppercase tracking-wider block mb-2', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                Aspect Ratio
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                {ASPECT_RATIOS.map((ar) => (
                  <button
                    type="button"
                    key={ar.id}
                    onClick={() => setAspectRatio(ar.id)}
                    className={cn(
                      "min-h-[38px] py-1.5 rounded-xl text-xs font-semibold transition text-center",
                      aspectRatio === ar.id
                        ? "text-onmedia shadow"
                        : isDark
                        ? "bg-white/5 text-arv-ink-muted hover:text-onmedia"
                        : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
                    )}
                    style={aspectRatio === ar.id ? { background: BRAND_GRADIENT } : undefined}
                  >
                    {ar.id}
                  </button>
                ))}
              </div>
            </div>

            {/* Spacing & Radius Sliders */}
            <div className="space-y-3">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className={cn('font-medium', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>Border Spacing</span>
                  <span className="font-mono text-arvdoul-purple">{spacing}px</span>
                </div>
                <input aria-label="Border Spacing"
                  type="range"
                  min="0"
                  max="24"
                  value={spacing}
                  onChange={(e) => setSpacing(Number(e.target.value))}
                  className="w-full accent-arvdoul-purple"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className={cn('font-medium', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>Corner Roundness</span>
                  <span className="font-mono text-arvdoul-purple">{radius}px</span>
                </div>
                <input aria-label="Corner Roundness"
                  type="range"
                  min="0"
                  max="32"
                  value={radius}
                  onChange={(e) => setRadius(Number(e.target.value))}
                  className="w-full accent-arvdoul-purple"
                />
              </div>
            </div>

            {/* Background Color */}
            <div>
              <label className={cn('text-xs font-bold uppercase tracking-wider block mb-2', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
                Background Theme
              </label>
              <div className="flex items-center gap-2">
                {BACKGROUND_COLORS.map((bg) => (
                  <button
                    type="button"
                    key={bg.id}
                    onClick={() => setBgColor(bg.color)}
                    style={{ background: bg.color }}
                    className={cn(
                      "w-7 h-7 rounded-full border-2 transition-all",
                      bgColor === bg.color
                        ? "border-arvdoul-purple scale-110"
                        : isDark ? "border-white/15 opacity-85 hover:opacity-100" : "border-arv-line opacity-85 hover:opacity-100"
                    )}
                    aria-label={`Background: ${bg.label}`}
                    title={bg.label}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className={cn('px-6 py-3.5 border-t flex items-center justify-between shrink-0', isDark ? 'border-white/10' : 'border-arv-line')}>
          <button
            type="button"
            onClick={onClose}
            className={cn('min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold', isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink')}
          >
            Cancel
          </button>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => handleExport(false)}
              disabled={selectedImages.length < 2 || isExporting}
              className={cn(
                'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-40',
                isDark ? 'bg-white/10 hover:bg-white/20 text-onmedia' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink border border-arv-line'
              )}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save File</span>
            </button>

            <button
              type="button"
              onClick={() => handleExport(true)}
              disabled={selectedImages.length < 2 || isExporting}
              className="min-h-[44px] px-5 py-2.5 rounded-full hover:opacity-95 text-onmedia text-xs font-bold shadow-lg shadow-black/25 active:scale-95 transition disabled:opacity-40 flex items-center gap-1.5"
              style={{ background: BRAND_GRADIENT }}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Add to Post</span>
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
