// src/screens/ThumbnailDesigner/ThumbnailDesignerScreen.jsx
//
// Global · Contextual · Intelligent · Full Canvas Manipulation · Multi-Photo Filmstrip · 10-Tool Grid

import { logger as __log } from '../../utils/Logger.js';
import { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { useTheme } from '../../context/ThemeContext';
import { cn } from '../../lib/utils';
import { tokens } from '../../design-system/tokens.js';
import { ChevronLeft, Undo2, Redo2, Layers, Sparkles, Wand2, Scissors, ChevronDown, Crop, Sliders, Sparkle, Zap, Minus, Plus, Maximize2, Image as ImageIcon, Type, Pencil, Smile, Square, MoreHorizontal, Columns, RotateCcw, Clock, SlidersHorizontal, Download, Eye, EyeOff, Trash2, X } from "lucide-react";
import { LazyImage } from '../../components/Shared/LazyImage';

// Studio base canvas presets (vector gradient artwork, self-contained SVG)
const STUDIO_CANVASES = [
  {
    id: 'photo-1',
    num: 1,
    name: 'Neon Cyber',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%238B1EF3"/><stop offset="50%" stop-color="%234431F7"/><stop offset="100%" stop-color="%23055BFB"/></linearGradient></defs><rect width="100%" height="100%" fill="url(%23g1)"/></svg>',
  },
  {
    id: 'photo-2',
    num: 2,
    name: 'Sunset Glow',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g2" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23FF512F"/><stop offset="50%" stop-color="%23F09819"/><stop offset="100%" stop-color="%23DD2476"/></linearGradient></defs><rect width="100%" height="100%" fill="url(%23g2)"/></svg>',
  },
  {
    id: 'photo-3',
    num: 3,
    name: 'Midnight Urban',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g3" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%230F2027"/><stop offset="50%" stop-color="%23203A43"/><stop offset="100%" stop-color="%232C5364"/></linearGradient></defs><rect width="100%" height="100%" fill="url(%23g3)"/></svg>',
  },
  {
    id: 'photo-4',
    num: 4,
    name: 'Cosmic Sky',
    url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><defs><linearGradient id="g4" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="%23141E30"/><stop offset="50%" stop-color="%23243B55"/><stop offset="100%" stop-color="%23000428"/></linearGradient></defs><rect width="100%" height="100%" fill="url(%23g4)"/></svg>',
  },
];

// Honest empty initial composition (base canvas only, user adds custom layers)
const INITIAL_LAYERS = [
  {
    id: 'layer-bg',
    name: 'Base Canvas',
    type: 'image',
    visible: true,
    locked: true,
    opacity: 100,
  },
];

// Available fonts for text tool
const FONT_OPTIONS = [
  { id: 'anton', name: 'Anton', family: "'Anton', sans-serif" },
  { id: 'playfair', name: 'Playfair Display', family: "'Playfair Display', serif" },
  { id: 'poppins', name: 'Poppins', family: "'Poppins', sans-serif" },
  { id: 'bebas', name: 'BEBAS NEUE', family: "'Bebas Neue', sans-serif" },
  { id: 'pacifico', name: 'Pacifico', family: "'Pacifico', cursive" },
  { id: 'montserrat', name: 'Montserrat', family: "'Montserrat', sans-serif" },
];

// Presets for Quick Filters
const FILTER_PRESETS = [
  { id: 'normal', name: 'Original', filter: 'none' },
  { id: 'v1', name: 'Vibrant', filter: 'contrast(125%) saturate(145%) brightness(105%)' },
  { id: 'v2', name: 'Sunset Warm', filter: 'sepia(30%) saturate(160%) hue-rotate(-15deg)' },
  { id: 'v3', name: 'Cool Nordic', filter: 'hue-rotate(20deg) saturate(120%) brightness(105%)' },
  { id: 'v4', name: 'B&W Noir', filter: 'grayscale(100%) contrast(140%)' },
  { id: 'v5', name: 'Cyber Neon', filter: 'contrast(140%) saturate(180%) hue-rotate(25deg)' },
  { id: 'v6', name: 'Moody Cinema', filter: 'contrast(160%) brightness(90%) saturate(120%)' },
];

// Tool Categories
const CATEGORIES = [
  { id: 'favorites', label: 'Favorites' },
  { id: 'all', label: 'All Tools' },
  { id: 'ai', label: 'AI Tools', isNew: true },
  { id: 'adjust', label: 'Adjust' },
  { id: 'draw', label: 'Draw' },
  { id: 'filters', label: 'Filters' },
];

// 10 Core Tools (2 rows × 5 columns)
const GRID_TOOLS = [
  { id: 'crop', label: 'Crop', icon: Crop },
  { id: 'adjust', label: 'Adjust', icon: Sliders },
  { id: 'filters', label: 'Filters', icon: Sparkle },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'draw', label: 'Draw', icon: Pencil },
  { id: 'stickers', label: 'Stickers', icon: Smile },
  { id: 'frames', label: 'Frames', icon: Square },
  { id: 'effects', label: 'Effects', icon: Zap },
  { id: 'ai-enhance', label: 'AI Enhance', icon: Sparkles, isAi: true },
  { id: 'more', label: 'More', icon: MoreHorizontal },
];

// Bottom primary navigation items
const BOTTOM_NAV_TABS = [
  { id: 'tools', label: 'Tools', icon: SlidersHorizontal },
  { id: 'presets', label: 'Presets', icon: Sparkles },
  { id: 'history', label: 'History', icon: Clock },
  { id: 'compare', label: 'Compare', icon: Columns },
  { id: 'reset', label: 'Reset', icon: RotateCcw },
];

export default function ThumbnailDesignerScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = location.state?.returnTo || null;
  const incomingThumbnailSource = location.state?.videoThumbnailSource || null;
  const incomingThumbnailFile = location.state?.videoThumbnailFile || null;
  const { theme } = useTheme();
  const _isDark = theme !== 'light';

  // Photo filmstrip state
  const [photos, setPhotos] = useState(STUDIO_CANVASES);
  const [activePhotoId, setActivePhotoId] = useState('photo-2'); // Photo 2 selected as in Image 3
  const fileInputRef = useRef(null);
  const ownedPhotoUrlsRef = useRef([]);

  useEffect(() => {
    let resolvedUrl = incomingThumbnailSource;
    if (incomingThumbnailFile instanceof Blob) {
      resolvedUrl = URL.createObjectURL(incomingThumbnailFile);
      ownedPhotoUrlsRef.current.push(resolvedUrl);
    }
    if (resolvedUrl) {
      const seedId = 'video-thumb-seed';
      setPhotos((prev) => {
        if (prev.some((p) => p.id === seedId && p.url === resolvedUrl)) return prev;
        return [
          { id: seedId, num: 0, name: 'Video Frame', url: resolvedUrl },
          ...prev.filter((p) => p.id !== seedId),
        ];
      });
      setActivePhotoId(seedId);
    }
  }, [incomingThumbnailFile, incomingThumbnailSource]);

  useEffect(() => {
    return () => {
      ownedPhotoUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      ownedPhotoUrlsRef.current = [];
    };
  }, []);

  // Active Category & Active Tool
  const [activeCategory, setActiveCategory] = useState('all');
  const [activeTool, setActiveTool] = useState(null); // 'crop' | 'adjust' | 'filters' | 'text' | 'draw' | 'stickers' | 'frames' | 'effects' | 'ai-enhance' | 'more'
  const [bottomNavTab, setBottomNavTab] = useState('tools');

  // Zoom & Viewport state
  const [zoomLevel, setZoomLevel] = useState(100);

  // Canvas Adjustments
  const [adjustments, setAdjustments] = useState({
    brightness: 105,
    contrast: 120,
    saturation: 135,
    warmth: 10,
    vignette: 15,
    blur: 0,
  });

  // Active Filter
  const [activeFilter, setActiveFilter] = useState('v1');

  // Layers
  const [layers, setLayers] = useState(INITIAL_LAYERS);
  const [selectedLayerId, setSelectedLayerId] = useState('layer-bg');
  const [showLayersModal, setShowLayersModal] = useState(false);

  // History Stacks
  const [history, setHistory] = useState([{ adjustments: { ...adjustments }, filter: 'v1', layers: [...layers] }]);
  const [historyIndex, setHistoryIndex] = useState(0);

  // Comparison & Export states
  const [isComparing, setIsComparing] = useState(false);
  const [compareSlider, setCompareSlider] = useState(50);
  const [draggingCompare, setDraggingCompare] = useState(false);
  const compareFrameRef = useRef(null);
  const [isExporting, setIsExporting] = useState(false);

  // Drawing state
  const [drawColor, setDrawColor] = useState(tokens.color.brand.violet);
  const [drawSize, setDrawSize] = useState(8);
  const drawCanvasRef = useRef(null);
  const isDrawingRef = useRef(false);
  const drawSnapshotsRef = useRef([]);

  // Layer pointer dragging state
  const draggingLayerRef = useRef(null);

  // Real RGB Histogram computed from canvas pixels
  const [histogram, setHistogram] = useState({ r: [], g: [], b: [], unavailable: false });

  // Crop aspect
  const [cropAspect, setCropAspect] = useState('16:9'); // '16:9' | '9:16' | '1:1' | '4:3' | 'free'

  // Frame styling & Orientation state
  const [activeFrame, setActiveFrame] = useState('none'); // 'none' | 'neon' | 'cinematic' | 'minimal' | 'cyber' | 'vintage'
  const [orientation, setOrientation] = useState({ flipH: false, flipV: false, rotate: 0 });

  // Active current image URL
  const currentPhoto = useMemo(() => {
    return photos.find((p) => p.id === activePhotoId) || photos[0];
  }, [photos, activePhotoId]);

  // Filtered tools based on category
  const filteredTools = useMemo(() => {
    switch (activeCategory) {
      case 'favorites':
        return GRID_TOOLS.filter((t) => ['crop', 'adjust', 'filters', 'text', 'ai-enhance'].includes(t.id));
      case 'ai':
        return GRID_TOOLS.filter((t) => t.isAi || ['effects', 'adjust'].includes(t.id));
      case 'adjust':
        return GRID_TOOLS.filter((t) => ['crop', 'adjust', 'effects', 'more'].includes(t.id));
      case 'draw':
        return GRID_TOOLS.filter((t) => ['draw', 'text', 'stickers', 'frames'].includes(t.id));
      case 'filters':
        return GRID_TOOLS.filter((t) => ['filters', 'effects'].includes(t.id));
      default:
        return GRID_TOOLS;
    }
  }, [activeCategory]);

  // Combined CSS Filter Calculation
  const computedFilter = useMemo(() => {
    const preset = FILTER_PRESETS.find((p) => p.id === activeFilter);
    const presetStyle = preset && preset.id !== 'normal' ? preset.filter : '';
    const warmStyle =
      adjustments.warmth > 0
        ? `sepia(${Math.min(100, adjustments.warmth)}%)`
        : adjustments.warmth < 0
        ? `hue-rotate(${Math.max(-45, adjustments.warmth)}deg)`
        : '';
    const adjStyle = `brightness(${adjustments.brightness}%) contrast(${adjustments.contrast}%) saturate(${adjustments.saturation}%) blur(${adjustments.blur}px) ${warmStyle}`.trim();
    return `${adjStyle} ${presetStyle}`.trim();
  }, [adjustments, activeFilter]);

  // Compute live 32-bin RGB histogram from rendered pixels whenever photo or adjustments change
  useEffect(() => {
    if (!currentPhoto?.url) return undefined;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      try {
        const w = 128;
        const h = 72;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        if (ctx.filter !== undefined) ctx.filter = computedFilter;
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        const bins = 32;
        const rHist = new Array(bins).fill(0);
        const gHist = new Array(bins).fill(0);
        const bHist = new Array(bins).fill(0);
        for (let i = 0; i < data.length; i += 4) {
          rHist[Math.min(bins - 1, Math.floor((data[i] / 256) * bins))] += 1;
          gHist[Math.min(bins - 1, Math.floor((data[i + 1] / 256) * bins))] += 1;
          bHist[Math.min(bins - 1, Math.floor((data[i + 2] / 256) * bins))] += 1;
        }
        const maxPeak = Math.max(1, ...rHist, ...gHist, ...bHist);
        setHistogram({
          r: rHist.map((v) => v / maxPeak),
          g: gHist.map((v) => v / maxPeak),
          b: bHist.map((v) => v / maxPeak),
          unavailable: false,
        });
      } catch {
        setHistogram({ r: [], g: [], b: [], unavailable: true });
      }
    };
    img.onerror = () => {
      if (!cancelled) setHistogram({ r: [], g: [], b: [], unavailable: true });
    };
    img.src = currentPhoto.url;
    return () => { cancelled = true; };
  }, [currentPhoto?.url, computedFilter]);

  // Push Snapshot
  const pushState = useCallback((newAdj, newFilter, newLayers) => {
    const snapshot = {
      adjustments: newAdj || { ...adjustments },
      filter: newFilter || activeFilter,
      layers: newLayers ? [...newLayers] : [...layers],
    };
    const updated = history.slice(0, historyIndex + 1);
    setHistory([...updated, snapshot]);
    setHistoryIndex(updated.length);
  }, [adjustments, activeFilter, layers, history, historyIndex]);

  // Undo / Redo
  const handleUndo = useCallback(() => {
    if (historyIndex > 0) {
      const prev = history[historyIndex - 1];
      setAdjustments(prev.adjustments);
      setActiveFilter(prev.filter);
      setLayers(prev.layers);
      setHistoryIndex((i) => i - 1);
      toast.info('Undo');
    }
  }, [history, historyIndex]);

  const handleRedo = useCallback(() => {
    if (historyIndex < history.length - 1) {
      const next = history[historyIndex + 1];
      setAdjustments(next.adjustments);
      setActiveFilter(next.filter);
      setLayers(next.layers);
      setHistoryIndex((i) => i + 1);
      toast.info('Redo');
    }
  }, [history, historyIndex]);

  // Add new photo upload
  const handleAddPhoto = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    ownedPhotoUrlsRef.current.push(url);
    const newPhoto = {
      id: `photo-${Date.now()}`,
      num: photos.length + 1,
      name: file.name.substring(0, 14),
      url,
    };
    setPhotos((prev) => [...prev, newPhoto]);
    setActivePhotoId(newPhoto.id);
    toast.success(`Photo ${newPhoto.num} added to session`);
  };

  // Tool actions. Auto Enhance is a deterministic local adjustment, applied
  // immediately — there is no image-generation backend, so the buttons that
  // would need one report that honestly instead of faking a success toast.
  const handleAiAction = (actionType) => {
    if (actionType === 'AI Enhance') {
      const enhanced = {
        brightness: 112,
        contrast: 128,
        saturation: 142,
        warmth: 12,
        vignette: 20,
        blur: 0,
      };
      setAdjustments(enhanced);
      setActiveFilter('v1');
      pushState(enhanced, 'v1', layers);
      toast.success('Auto Enhance applied.');
      return;
    }
    toast.info(`${actionType} is not available yet.`);
  };

  // Render canvas to blob/dataUrl for export or CreateVideo return handoff
  const renderCompositionCanvas = async () => {
    let exportW = 3840;
    let exportH = 2160;
    if (cropAspect === '1:1') {
      exportW = 2160;
      exportH = 2160;
    } else if (cropAspect === '9:16') {
      exportW = 1215;
      exportH = 2160;
    } else if (cropAspect === '4:3') {
      exportW = 2880;
      exportH = 2160;
    }

    const canvas = document.createElement('canvas');
    canvas.width = exportW;
    canvas.height = exportH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
      img.src = currentPhoto.url;
    });

    if (ctx.filter !== undefined) {
      ctx.filter = computedFilter;
    }

    const imgW = img.naturalWidth || img.width || exportW;
    const imgH = img.naturalHeight || img.height || exportH;
    const isRotatedQuarterTurn = Math.abs(orientation.rotate % 180) === 90;
    const targetW = isRotatedQuarterTurn ? exportH : exportW;
    const targetH = isRotatedQuarterTurn ? exportW : exportH;
    const coverScale = Math.max(targetW / imgW, targetH / imgH);
    const drawW = imgW * coverScale;
    const drawH = imgH * coverScale;

    ctx.save();
    ctx.translate(exportW / 2, exportH / 2);
    ctx.rotate((orientation.rotate * Math.PI) / 180);
    ctx.scale(orientation.flipH ? -1 : 1, orientation.flipV ? -1 : 1);
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    if (ctx.filter !== undefined) {
      ctx.filter = 'none';
    }

    if (adjustments.vignette > 0) {
      const gradient = ctx.createRadialGradient(
        exportW / 2, exportH / 2, exportW * 0.2,
        exportW / 2, exportH / 2, exportW * 0.75
      );
      gradient.addColorStop(0, 'rgba(0,0,0,0)');
      gradient.addColorStop(1, `rgba(0,0,0,${Math.min(0.9, adjustments.vignette / 100)})`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, exportW, exportH);
    }

    if (activeFrame === 'neon') {
      ctx.strokeStyle = tokens.color.brand.violet;
      ctx.lineWidth = 36;
      ctx.strokeRect(18, 18, exportW - 36, exportH - 36);
    } else if (activeFrame === 'cinematic') {
      ctx.fillStyle = '#000000';
      const barH = exportH * 0.12;
      ctx.fillRect(0, 0, exportW, barH);
      ctx.fillRect(0, exportH - barH, exportW, barH);
    } else if (activeFrame === 'minimal') {
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 14;
      ctx.strokeRect(36, 36, exportW - 72, exportH - 72);
    } else if (activeFrame === 'cyber') {
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)';
      ctx.lineWidth = 18;
      ctx.strokeRect(9, 9, exportW - 18, exportH - 18);
      const inset = 36;
      const arm = 72;
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.moveTo(inset, inset + arm); ctx.lineTo(inset, inset); ctx.lineTo(inset + arm, inset);
      ctx.moveTo(exportW - inset - arm, inset); ctx.lineTo(exportW - inset, inset); ctx.lineTo(exportW - inset, inset + arm);
      ctx.moveTo(inset, exportH - inset - arm); ctx.lineTo(inset, exportH - inset); ctx.lineTo(inset + arm, exportH - inset);
      ctx.moveTo(exportW - inset - arm, exportH - inset); ctx.lineTo(exportW - inset, exportH - inset); ctx.lineTo(exportW - inset, exportH - inset - arm);
      ctx.stroke();
    } else if (activeFrame === 'vintage') {
      ctx.strokeStyle = '#f4eedb';
      ctx.lineWidth = 72;
      ctx.strokeRect(36, 36, exportW - 72, exportH - 72);
    }

    if (drawCanvasRef.current) {
      ctx.drawImage(drawCanvasRef.current, 0, 0, exportW, exportH);
    }

    [...layers].reverse().filter((l) => l.visible).forEach((layer) => {
      const lx = (layer.x / 100) * exportW;
      const ly = (layer.y / 100) * exportH;
      ctx.save();
      ctx.globalAlpha = layer.opacity / 100;

      if (layer.type === 'text') {
        const scaledFontSize = Math.max(32, Math.round((layer.fontSize / 32) * (exportW / 14)));
        const fontFamily = FONT_OPTIONS.find((f) => f.id === layer.font)?.family || 'sans-serif';
        ctx.font = `900 ${scaledFontSize}px ${fontFamily}`;
        ctx.fillStyle = layer.color || '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0,0,0,0.8)';
        ctx.shadowBlur = 24;
        ctx.shadowOffsetY = 8;
        ctx.fillText(layer.text, lx, ly);
      } else if (layer.type === 'sticker') {
        ctx.fillStyle = '#E11D48';
        ctx.beginPath();
        const badgeW = 280;
        const badgeH = 80;
        if (ctx.roundRect) {
          ctx.roundRect(lx - badgeW / 2, ly - badgeH / 2, badgeW, badgeH, 40);
        } else {
          ctx.rect(lx - badgeW / 2, ly - badgeH / 2, badgeW, badgeH);
        }
        ctx.fill();
        ctx.font = 'bold 36px sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(layer.label || 'PRO', lx, ly);
      }
      ctx.restore();
    });

    return { canvas, exportW, exportH };
  };

  // Export 4K or Apply Thumbnail back to calling composer
  const handleExport = async () => {
    setIsExporting(true);
    toast.loading(returnTo ? 'Preparing thumbnail...' : 'Rendering 4K (3840×2160) Ultra-HD Master...', { duration: 1500 });

    try {
      const { canvas, exportW, exportH } = await renderCompositionCanvas();

      if (returnTo) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
        if (!blob) throw new Error('Could not encode thumbnail');
        const thumbnailFile = new File([blob], `thumbnail_${Date.now()}.jpg`, { type: 'image/jpeg' });
        const thumbnailUrl = URL.createObjectURL(blob);
        setIsExporting(false);
        toast.success('Thumbnail applied');
        const returnDraftId = location.state?.draftId || null;
        const returnMediaId = location.state?.mediaId || null;
        navigate(returnTo, {
          state: {
            thumbnailFile,
            thumbnailUrl,
            prefillType: 'video',
            draftId: returnDraftId,
            mediaId: returnMediaId,
          },
        });
        return;
      }

      const dataUrl = canvas.toDataURL('image/png');
      const downloadLink = document.createElement('a');
      downloadLink.href = dataUrl;
      downloadLink.download = `arvdoul_studio_4k_${Date.now()}.png`;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);

      setIsExporting(false);
      toast.success(`Master exported in ${exportW}×${exportH}`);
    } catch (err) {
      __log.warn('Canvas export failed:', err);
      setIsExporting(false);
      toast.error('Export failed — the master could not be rendered.');
    }
  };

  // Reset
  const handleReset = () => {
    const defaultAdj = { brightness: 100, contrast: 100, saturation: 100, warmth: 0, vignette: 0, blur: 0 };
    setAdjustments(defaultAdj);
    setActiveFilter('normal');
    setZoomLevel(100);
    pushState(defaultAdj, 'normal', layers);
    toast.info('Adjustments reset to original');
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#03071B] text-white select-none overflow-hidden font-sans">
      {/* ========================================================
          1. TOP APP BAR (EXACT IMAGE 3 SPEC)
          Back Button | 4K Badge | Undo / Redo | Zoom % | Histogram | Export Button
      ======================================================== */}
      <header className="h-14 sm:h-16 px-3 sm:px-6 bg-[#03071B]/95 border-b border-white/[0.08] flex items-center justify-between z-30 shrink-0 backdrop-blur-xl">
        {/* Left: Back Arrow + 4K Badge */}
        <div className="flex items-center gap-3 sm:gap-4">
          <button
            onClick={() => navigate(-1)}
            aria-label="Back"
            className="min-w-[44px] min-h-[44px] w-11 h-11 rounded-full bg-white/[0.07] hover:bg-white/[0.14] border border-white/[0.1] flex items-center justify-center transition-all active:scale-95"
          >
            <ChevronLeft className="w-5 h-5 text-white" />
          </button>

          {/* 4K 3840 x 2160 Badge */}
          <div className="flex items-center gap-2 px-2.5 sm:px-3 py-1 rounded-full bg-gradient-to-r from-purple-950/60 to-indigo-950/60 border border-purple-500/40 shadow-[0_0_12px_rgba(139,30,243,0.3)]">
            <span className="text-[10px] sm:text-xs font-black tracking-wider px-1.5 py-0.2 rounded bg-purple-600 text-white shadow-sm">
              4K
            </span>
            <span className="text-[11px] sm:text-xs font-mono font-bold tracking-tight text-purple-200">
              3840 x 2160
            </span>
          </div>
        </div>

        {/* Center: Undo + Redo + Zoom readout */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            onClick={handleUndo}
            disabled={historyIndex === 0}
            aria-label="Undo"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all',
              historyIndex > 0
                ? 'bg-white/[0.07] hover:bg-white/[0.15] text-white active:scale-95'
                : 'bg-white/[0.03] text-white/30 cursor-not-allowed'
            )}
          >
            <Undo2 className="w-4 h-4" />
          </button>

          <button
            onClick={handleRedo}
            disabled={historyIndex >= history.length - 1}
            aria-label="Redo"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all',
              historyIndex < history.length - 1
                ? 'bg-white/[0.07] hover:bg-white/[0.15] text-white active:scale-95'
                : 'bg-white/[0.03] text-white/30 cursor-not-allowed'
            )}
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <div className="hidden sm:flex items-center px-2 py-0.5 rounded-full bg-white/[0.05] border border-white/[0.08] text-[11px] font-mono text-white/70">
            {zoomLevel}%
          </div>
        </div>

        {/* Right: Color Histogram + Export/Apply Button */}
        <div className="flex items-center gap-2.5 sm:gap-4">
          {/* Live Pixel RGB Histogram */}
          <div
            className="w-16 sm:w-20 h-7 sm:h-8 rounded-lg bg-black/50 border border-white/[0.1] p-1 flex items-center justify-center overflow-hidden shadow-inner"
            title={histogram.unavailable ? 'Histogram unavailable for cross-origin asset' : 'Live RGB Histogram'}
          >
            {histogram.unavailable || histogram.r.length === 0 ? (
              <span className="text-[9px] font-mono text-white/40">RGB N/A</span>
            ) : (
              <svg className="w-full h-full" viewBox="0 0 100 40" preserveAspectRatio="none">
                {(['r', 'g', 'b']).map((ch) => {
                  const pts = histogram[ch]
                    .map((val, idx) => {
                      const px = (idx / Math.max(1, histogram[ch].length - 1)) * 100;
                      const py = 39 - Math.min(38, val * 36);
                      return `${px.toFixed(1)},${py.toFixed(1)}`;
                    })
                    .join(' ');
                  const stroke =
                    ch === 'r' ? tokens.color.semantic.error : ch === 'g' ? tokens.color.semantic.success : tokens.color.brand.blue;
                  return (
                    <polyline
                      key={ch}
                      points={pts}
                      fill="none"
                      stroke={stroke}
                      strokeWidth="1.5"
                      opacity="0.88"
                    />
                  );
                })}
              </svg>
            )}
          </div>

          {/* Glowing Purple Export / Use Thumbnail Button */}
          <button
            onClick={handleExport}
            disabled={isExporting}
            className="min-h-[44px] px-3.5 sm:px-5 py-2 rounded-full bg-gradient-to-r from-arvdoul-purple via-[#7015E0] to-arvdoul-blue text-white text-xs sm:text-sm font-bold tracking-wide shadow-[0_0_20px_rgba(139,30,243,0.5)] hover:brightness-110 active:scale-95 transition-all flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            <span>{returnTo ? 'Use Cover' : 'Export'}</span>
          </button>
        </div>
      </header>

      {/* ========================================================
          2. MAIN WORKSPACE / CANVAS STAGE (IMAGE 3 SPEC)
          - Left Floating Vertical Pill (Layers 3, AI Enhance, Magic Eraser, Remove BG, Chevron)
          - Right Floating Vertical Pill (Crop, Adjust, Filters, Effects)
          - Bottom-Center Floating Zoom Controller (— 100% + [ ])
      ======================================================== */}
      <div className="relative flex-1 bg-[#04081E] flex items-center justify-center p-3 sm:p-6 overflow-hidden">
        {/* Subtle Backdrop Glow */}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_#0c143d_0%,_#03071B_70%)] pointer-events-none" />

        {/* Center Canvas Frame */}
        <div
          ref={compareFrameRef}
          onPointerDown={isComparing ? () => setDraggingCompare(true) : undefined}
          onPointerMove={(e) => {
            if (isComparing && draggingCompare) {
              const rect = compareFrameRef.current?.getBoundingClientRect();
              if (!rect?.width) return;
              const pct = ((e.clientX - rect.left) / rect.width) * 100;
              setCompareSlider(Math.min(100, Math.max(0, pct)));
            } else if (draggingLayerRef.current) {
              const rect = compareFrameRef.current?.getBoundingClientRect();
              if (!rect?.width || !rect?.height) return;
              const xPct = Math.min(95, Math.max(5, ((e.clientX - rect.left) / rect.width) * 100));
              const yPct = Math.min(95, Math.max(5, ((e.clientY - rect.top) / rect.height) * 100));
              const dragId = draggingLayerRef.current;
              setLayers((prev) =>
                prev.map((l) => (l.id === dragId ? { ...l, x: Number(xPct.toFixed(1)), y: Number(yPct.toFixed(1)) } : l))
              );
            }
          }}
          onPointerUp={() => {
            if (draggingCompare) setDraggingCompare(false);
            if (draggingLayerRef.current) {
              draggingLayerRef.current = null;
              pushState(adjustments, activeFilter, layers);
            }
          }}
          onPointerLeave={() => {
            if (draggingCompare) setDraggingCompare(false);
            draggingLayerRef.current = null;
          }}
          className={cn(
            'relative w-full max-w-3xl aspect-[16/10] sm:aspect-[16/9] rounded-2xl sm:rounded-3xl overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.85)] border border-white/[0.12] bg-black transition-transform duration-200',
            cropAspect === '1:1' && 'max-w-md aspect-square',
            cropAspect === '9:16' && 'max-w-xs aspect-[9/16]',
            isComparing && 'cursor-ew-resize touch-none'
          )}
          style={{
            transform: `scale(${zoomLevel / 100})`,
          }}
        >
          {/* Main Background Artwork */}
          <LazyImage
            src={currentPhoto.url}
            alt={currentPhoto.name}
            referrerPolicy="no-referrer"
            style={{
              filter: computedFilter,
              transform: `rotate(${orientation.rotate}deg) scaleX(${orientation.flipH ? -1 : 1}) scaleY(${orientation.flipV ? -1 : 1})`,
            }}
            className="w-full h-full object-cover transition-all duration-300"
          />

          {/* Vignette Overlay if adjusted */}
          {adjustments.vignette > 0 && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                boxShadow: `inset 0 0 ${adjustments.vignette * 1.8}px rgba(0,0,0,0.85)`,
              }}
            />
          )}

          {/* Frame Overlays */}
          {activeFrame === 'neon' && (
            <div className="absolute inset-0 border-4 border-purple-500 shadow-[inset_0_0_24px_rgba(139,30,243,0.8),0_0_24px_rgba(139,30,243,0.8)] pointer-events-none rounded-xl" />
          )}
          {activeFrame === 'cinematic' && (
            <div className="absolute inset-0 pointer-events-none flex flex-col justify-between">
              <div className="h-10 sm:h-14 bg-black w-full" />
              <div className="h-10 sm:h-14 bg-black w-full" />
            </div>
          )}
          {activeFrame === 'minimal' && (
            <div className="absolute inset-3 border border-white/60 pointer-events-none rounded-lg" />
          )}
          {activeFrame === 'cyber' && (
            <div className="absolute inset-0 border-2 border-cyan-400/80 shadow-[inset_0_0_18px_rgba(6,182,212,0.5)] pointer-events-none">
              <div className="absolute top-2 left-2 w-3 h-3 border-t-2 border-l-2 border-pink-500" />
              <div className="absolute top-2 right-2 w-3 h-3 border-t-2 border-r-2 border-pink-500" />
              <div className="absolute bottom-2 left-2 w-3 h-3 border-b-2 border-l-2 border-pink-500" />
              <div className="absolute bottom-2 right-2 w-3 h-3 border-b-2 border-r-2 border-pink-500" />
            </div>
          )}
          {activeFrame === 'vintage' && (
            <div className="absolute inset-0 border-8 border-[#f4eedb] shadow-inner pointer-events-none" />
          )}

          {/* Freehand Drawing Overlay Canvas */}
          <canvas
            ref={drawCanvasRef}
            width={1280}
            height={720}
            onPointerDown={(e) => {
              if (activeTool !== 'draw') return;
              const canvas = drawCanvasRef.current;
              const ctx = canvas?.getContext('2d');
              if (!canvas || !ctx) return;
              drawSnapshotsRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
              const rect = canvas.getBoundingClientRect();
              const cx = ((e.clientX - rect.left) / rect.width) * canvas.width;
              const cy = ((e.clientY - rect.top) / rect.height) * canvas.height;
              isDrawingRef.current = true;
              ctx.strokeStyle = drawColor;
              ctx.lineWidth = drawSize * 2;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.beginPath();
              ctx.moveTo(cx, cy);
            }}
            onPointerMove={(e) => {
              if (activeTool !== 'draw' || !isDrawingRef.current) return;
              const canvas = drawCanvasRef.current;
              const ctx = canvas?.getContext('2d');
              if (!canvas || !ctx) return;
              const rect = canvas.getBoundingClientRect();
              const cx = ((e.clientX - rect.left) / rect.width) * canvas.width;
              const cy = ((e.clientY - rect.top) / rect.height) * canvas.height;
              ctx.lineTo(cx, cy);
              ctx.stroke();
            }}
            onPointerUp={() => { isDrawingRef.current = false; }}
            onPointerLeave={() => { isDrawingRef.current = false; }}
            className={cn(
              'absolute inset-0 w-full h-full z-10 touch-none',
              activeTool === 'draw' ? 'cursor-crosshair pointer-events-auto' : 'pointer-events-none'
            )}
          />

          {/* Dynamic Layers (Text & Stickers) — pointer-draggable */}
          {[...layers]
            .reverse()
            .filter((l) => l.visible)
            .map((layer) => {
              if (layer.type === 'text') {
                return (
                  <div
                    key={layer.id}
                    role="button"
                    tabIndex={0}
                    onPointerDown={(e) => {
                      if (layer.locked || activeTool === 'draw') return;
                      e.stopPropagation();
                      setSelectedLayerId(layer.id);
                      draggingLayerRef.current = layer.id;
                    }}
                    onClick={() => setSelectedLayerId(layer.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') setSelectedLayerId(layer.id); }}
                    className="absolute cursor-move z-10 select-none group touch-none"
                    style={{
                      left: `${layer.x}%`,
                      top: `${layer.y}%`,
                      transform: 'translate(-50%, -50%)',
                      opacity: layer.opacity / 100,
                    }}
                  >
                    <div
                      className={cn(
                        'px-4 py-1.5 rounded-lg border-2 transition-colors',
                        selectedLayerId === layer.id ? 'border-purple-500/80 bg-black/20' : 'border-transparent'
                      )}
                    >
                      <span
                        className="font-black tracking-wider drop-shadow-[0_4px_16px_rgba(0,0,0,0.9)]"
                        style={{
                          fontSize: `${layer.fontSize}px`,
                          color: layer.color,
                          fontFamily: FONT_OPTIONS.find((f) => f.id === layer.font)?.family || "'Bebas Neue', sans-serif",
                        }}
                      >
                        {layer.text}
                      </span>
                    </div>
                  </div>
                );
              }

              if (layer.type === 'sticker') {
                return (
                  <div
                    key={layer.id}
                    role="button"
                    tabIndex={0}
                    onPointerDown={(e) => {
                      if (layer.locked || activeTool === 'draw') return;
                      e.stopPropagation();
                      setSelectedLayerId(layer.id);
                      draggingLayerRef.current = layer.id;
                    }}
                    onClick={() => setSelectedLayerId(layer.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter') setSelectedLayerId(layer.id); }}
                    className="absolute cursor-move z-10 select-none touch-none"
                    style={{
                      left: `${layer.x}%`,
                      top: `${layer.y}%`,
                      transform: 'translate(-50%, -50%)',
                      opacity: layer.opacity / 100,
                    }}
                  >
                    <div className="px-3 py-1 rounded-full bg-arvdoul-gradient text-white text-xs font-black tracking-widest shadow-xl border border-white/20">
                      {layer.label}
                    </div>
                  </div>
                );
              }

              return null;
            })}

          {/* Interactive Split Comparison Slider */}
          {isComparing && (
            <div
              className="absolute inset-y-0 right-0 overflow-hidden border-l-2 border-white pointer-events-none shadow-2xl z-20"
              style={{ width: `${100 - compareSlider}%` }}
            >
              <LazyImage
                src={currentPhoto.url}
                alt="Original Unedited"
                referrerPolicy="no-referrer"
                className="absolute inset-0 w-full h-full object-cover filter-none"
                style={{ width: '100%', height: '100%' }}
              />
              <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-black/80 text-[10px] font-bold text-white uppercase tracking-wider">
                Original
              </div>
              {/* Divider handle — drag anywhere on the frame to move the split */}
              <div className="absolute top-1/2 -translate-y-1/2 -left-3 w-6 h-6 rounded-full bg-white shadow-lg flex items-center justify-center z-30">
                <span className="w-3 h-0.5 bg-gray-700 rounded-full" />
              </div>
            </div>
          )}
        </div>

        {/* ========================================================
            LEFT FLOATING PILL TOOLBAR (IMAGE 3 SPEC)
            - Layers (Badge 3)
            - AI Enhance (Sparkles)
            - Magic Eraser (Wand)
            - Remove BG (Scissors)
            - ChevronDown (Expand)
        ======================================================== */}
        <div className="absolute left-4 sm:left-8 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2 p-1.5 rounded-full bg-black/60 backdrop-blur-2xl border border-white/[0.12] shadow-2xl">
          {/* Layers Button with badge count '3' */}
          <button
            onClick={() => setShowLayersModal((s) => !s)}
            aria-label="Layers"
            className="relative w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-white flex items-center justify-center transition-all active:scale-95 group"
          >
            <Layers className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-gradient-to-r from-purple-600 to-indigo-600 text-white text-[9px] font-black flex items-center justify-center ring-2 ring-black shadow-md">
              {layers.length}
            </span>
          </button>

          {/* AI Enhance */}
          <button
            onClick={() => handleAiAction('AI Enhance')}
            aria-label="AI Enhance"
            className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-purple-300 flex items-center justify-center transition-all active:scale-95"
            title="AI Enhance"
          >
            <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-purple-400" />
          </button>

          {/* Magic Eraser */}
          <button
            onClick={() => handleAiAction('Magic Eraser')}
            aria-label="Magic Eraser"
            className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-amber-300 flex items-center justify-center transition-all active:scale-95"
            title="Magic Eraser"
          >
            <Wand2 className="w-4 h-4 sm:w-5 sm:h-5 text-amber-400" />
          </button>

          {/* Remove BG */}
          <button
            onClick={() => handleAiAction('Remove Background')}
            aria-label="Remove Background"
            className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.16] text-emerald-300 flex items-center justify-center transition-all active:scale-95"
            title="Remove Background"
          >
            <Scissors className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-400" />
          </button>

          {/* Chevron Down for more quick tools */}
          <button
            onClick={() => setActiveTool((prev) => (prev === 'more' ? null : 'more'))}
            aria-label="More Quick Tools"
            className="w-8 h-8 rounded-full hover:bg-white/[0.1] text-white/60 hover:text-white flex items-center justify-center transition-all"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>

        {/* ========================================================
            RIGHT FLOATING PILL TOOLBAR (IMAGE 3 SPEC)
            - Crop
            - Adjust
            - Filters
            - Effects
        ======================================================== */}
        <div className="absolute right-4 sm:right-8 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2 p-1.5 rounded-full bg-black/60 backdrop-blur-2xl border border-white/[0.12] shadow-2xl">
          <button
            onClick={() => setActiveTool((prev) => (prev === 'crop' ? null : 'crop'))}
            aria-label="Crop"
            className={cn(
              'w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all active:scale-95',
              activeTool === 'crop'
                ? 'bg-purple-600 text-white shadow-[0_0_15px_rgba(139,30,243,0.7)]'
                : 'bg-white/[0.08] hover:bg-white/[0.16] text-white'
            )}
            title="Crop"
          >
            <Crop className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          <button
            onClick={() => setActiveTool((prev) => (prev === 'adjust' ? null : 'adjust'))}
            aria-label="Adjust"
            className={cn(
              'w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all active:scale-95',
              activeTool === 'adjust'
                ? 'bg-purple-600 text-white shadow-[0_0_15px_rgba(139,30,243,0.7)]'
                : 'bg-white/[0.08] hover:bg-white/[0.16] text-white'
            )}
            title="Adjust"
          >
            <Sliders className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          <button
            onClick={() => setActiveTool((prev) => (prev === 'filters' ? null : 'filters'))}
            aria-label="Filters"
            className={cn(
              'w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all active:scale-95',
              activeTool === 'filters'
                ? 'bg-purple-600 text-white shadow-[0_0_15px_rgba(139,30,243,0.7)]'
                : 'bg-white/[0.08] hover:bg-white/[0.16] text-white'
            )}
            title="Filters"
          >
            <Sparkle className="w-4 h-4 sm:w-5 sm:h-5 text-purple-300" />
          </button>

          <button
            onClick={() => setActiveTool((prev) => (prev === 'effects' ? null : 'effects'))}
            aria-label="Effects"
            className={cn(
              'w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-all active:scale-95',
              activeTool === 'effects'
                ? 'bg-purple-600 text-white shadow-[0_0_15px_rgba(139,30,243,0.7)]'
                : 'bg-white/[0.08] hover:bg-white/[0.16] text-white'
            )}
            title="Effects"
          >
            <Zap className="w-4 h-4 sm:w-5 sm:h-5 text-amber-300" />
          </button>
        </div>

        {/* ========================================================
            BOTTOM-CENTER FLOATING ZOOM CONTROLLER (IMAGE 3 SPEC)
            - Zoom Out (—) | 100% | Zoom In (+) | Fit Screen [ ]
        ======================================================== */}
        <div className="absolute bottom-3 sm:bottom-5 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-1.5 rounded-full bg-black/65 backdrop-blur-2xl border border-white/[0.12] shadow-2xl">
          <button
            onClick={() => setZoomLevel((z) => Math.max(25, z - 15))}
            aria-label="Zoom Out"
            className="w-6 h-6 rounded-full hover:bg-white/[0.12] flex items-center justify-center text-white/80 hover:text-white transition"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>

          <span className="text-xs font-mono font-bold tracking-tight text-white/90 min-w-[42px] text-center">
            {zoomLevel}%
          </span>

          <button
            onClick={() => setZoomLevel((z) => Math.min(250, z + 15))}
            aria-label="Zoom In"
            className="w-6 h-6 rounded-full hover:bg-white/[0.12] flex items-center justify-center text-white/80 hover:text-white transition"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-white/20" />

          <button
            onClick={() => setZoomLevel(100)}
            aria-label="Fit to Screen"
            className="w-6 h-6 rounded-full hover:bg-white/[0.12] flex items-center justify-center text-white/80 hover:text-white transition"
            title="Reset to 100%"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ========================================================
          ACTIVE TOOL DRAWER / SUB-PANEL (EXPANDABLE)
      ======================================================== */}
      <AnimatePresence>
        {activeTool && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="bg-[#05081E]/95 border-t border-white/[0.08] px-4 sm:px-8 py-3.5 z-30 overflow-hidden shadow-2xl"
          >
            <div className="max-w-4xl mx-auto">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-black uppercase tracking-wider text-purple-400">
                  {activeTool} Controls
                </span>
                <button
                  onClick={() => setActiveTool(null)}
                  className="p-1 rounded-full hover:bg-white/10 text-white/60 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Crop Aspect Tool */}
              {activeTool === 'crop' && (
                <div className="flex items-center gap-3 overflow-x-auto no-scrollbar py-1">
                  {['16:9', '9:16', '1:1', '4:3', 'Free'].map((aspect) => (
                    <button
                      key={aspect}
                      onClick={() => {
                        setCropAspect(aspect);
                        toast.success(`Crop aspect ratio: ${aspect}`);
                      }}
                      className={cn(
                        'px-4 py-1.5 rounded-xl text-xs font-bold transition-all',
                        cropAspect === aspect
                          ? 'bg-purple-600 text-white shadow-md'
                          : 'bg-white/[0.06] text-white/70 hover:bg-white/[0.12]'
                      )}
                    >
                      {aspect}
                    </button>
                  ))}
                </div>
              )}

              {/* Adjust Sliders */}
              {activeTool === 'adjust' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Brightness</span>
                      <span className="font-mono text-purple-400">{adjustments.brightness}%</span>
                    </div>
                    <input aria-label="Brightness"
                      type="range"
                      min="50"
                      max="150"
                      value={adjustments.brightness}
                      onChange={(e) => setAdjustments((a) => ({ ...a, brightness: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Contrast</span>
                      <span className="font-mono text-purple-400">{adjustments.contrast}%</span>
                    </div>
                    <input aria-label="Contrast"
                      type="range"
                      min="50"
                      max="180"
                      value={adjustments.contrast}
                      onChange={(e) => setAdjustments((a) => ({ ...a, contrast: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Saturation</span>
                      <span className="font-mono text-purple-400">{adjustments.saturation}%</span>
                    </div>
                    <input aria-label="Saturation"
                      type="range"
                      min="0"
                      max="200"
                      value={adjustments.saturation}
                      onChange={(e) => setAdjustments((a) => ({ ...a, saturation: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* Filters Carousel */}
              {activeTool === 'filters' && (
                <div className="flex items-center gap-3 overflow-x-auto no-scrollbar py-1">
                  {FILTER_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      onClick={() => {
                        setActiveFilter(preset.id);
                        toast.success(`Filter ${preset.name} applied`);
                      }}
                      className={cn(
                        'flex flex-col items-center gap-1.5 p-1.5 rounded-xl border transition-all shrink-0',
                        activeFilter === preset.id
                          ? 'border-purple-500 bg-purple-600/20 shadow-[0_0_12px_rgba(139,30,243,0.4)]'
                          : 'border-white/10 hover:border-white/20 bg-white/[0.04]'
                      )}
                    >
                      <div className="w-14 h-14 rounded-lg overflow-hidden relative">
                        <LazyImage
                          src={currentPhoto.url}
                          alt={preset.name}
                          style={{ filter: preset.filter }}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <span className="text-[10px] font-bold text-slate-300">{preset.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Text Typography formatting */}
              {activeTool === 'text' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                    {FONT_OPTIONS.map((font) => (
                      <button
                        key={font.id}
                        onClick={() => {
                          setLayers((prev) =>
                            prev.map((l) => (l.id === selectedLayerId ? { ...l, font: font.id } : l))
                          );
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold whitespace-nowrap"
                        style={{ fontFamily: font.family }}
                      >
                        {font.name}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input aria-label="Enter typography text..."
                      type="text"
                      value={layers.find((l) => l.id === selectedLayerId && l.type === 'text')?.text || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLayers((prev) =>
                          prev.map((l) => (l.id === selectedLayerId ? { ...l, text: val } : l))
                        );
                      }}
                      placeholder="Select a text layer or click + Add Text"
                      className="flex-1 min-w-[160px] bg-white/[0.06] border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white outline-none focus:border-purple-500"
                    />
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-white/70">Size</span>
                      <input
                        aria-label="Text Font Size"
                        type="range"
                        min="20"
                        max="96"
                        value={layers.find((l) => l.id === selectedLayerId && l.type === 'text')?.fontSize || 54}
                        onChange={(e) => {
                          const size = Number(e.target.value);
                          setLayers((prev) =>
                            prev.map((l) => (l.id === selectedLayerId && l.type === 'text' ? { ...l, fontSize: size } : l))
                          );
                        }}
                        className="w-20 accent-purple-500 cursor-pointer"
                      />
                    </div>
                    <div className="flex items-center gap-1">
                      {['#FFFFFF', '#000000', tokens.color.semantic.warning, tokens.color.semantic.error, tokens.color.semantic.success, tokens.color.brand.violet].map((clr) => (
                        <button
                          type="button"
                          key={clr}
                          aria-label={`Text color ${clr}`}
                          onClick={() => {
                            setLayers((prev) =>
                              prev.map((l) => (l.id === selectedLayerId && l.type === 'text' ? { ...l, color: clr } : l))
                            );
                          }}
                          className="w-5 h-5 rounded-full border border-white/30 cursor-pointer"
                          style={{ backgroundColor: clr }}
                        />
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const newLayer = {
                          id: `layer-text-${Date.now()}`,
                          name: 'New Text',
                          type: 'text',
                          text: 'NEW HEADLINE',
                          font: 'bebas',
                          fontSize: 54,
                          color: '#FFFFFF',
                          x: 50,
                          y: 50,
                          visible: true,
                          locked: false,
                          opacity: 100,
                        };
                        setLayers((prev) => [newLayer, ...prev]);
                        setSelectedLayerId(newLayer.id);
                        toast.success('Text layer added — drag it directly on canvas');
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-bold text-white transition cursor-pointer"
                    >
                      + Add Text
                    </button>
                  </div>
                </div>
              )}

              {/* Drawing Tool */}
              {activeTool === 'draw' && (
                <div className="flex flex-wrap items-center gap-4 text-xs font-semibold">
                  <div className="flex items-center gap-2">
                    <span>Color:</span>
                    {[tokens.color.brand.violet, tokens.color.semantic.error, tokens.color.semantic.success, '#3B82F6', tokens.color.semantic.warning, '#FFFFFF'].map((color) => (
                      <button
                        type="button"
                        key={color}
                        aria-label={`Brush color ${color}`}
                        onClick={() => setDrawColor(color)}
                        className={cn(
                          'w-6 h-6 rounded-full border-2 transition cursor-pointer',
                          drawColor === color ? 'border-white scale-110 shadow-lg' : 'border-transparent'
                        )}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <span>Brush:</span>
                    <input aria-label="Brush:"
                      type="range"
                      min="2"
                      max="30"
                      value={drawSize}
                      onChange={(e) => setDrawSize(Number(e.target.value))}
                      className="accent-purple-500"
                    />
                  </div>

                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      onClick={() => {
                        const canvas = drawCanvasRef.current;
                        const ctx = canvas?.getContext('2d');
                        const snap = drawSnapshotsRef.current.pop();
                        if (ctx && snap) ctx.putImageData(snap, 0, 0);
                      }}
                      className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs cursor-pointer"
                    >
                      Undo Stroke
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const canvas = drawCanvasRef.current;
                        const ctx = canvas?.getContext('2d');
                        if (canvas && ctx) {
                          drawSnapshotsRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
                          ctx.clearRect(0, 0, canvas.width, canvas.height);
                        }
                      }}
                      className="px-3 py-1 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs cursor-pointer"
                    >
                      Clear Drawing
                    </button>
                  </div>
                </div>
              )}

              {/* Stickers & Badges */}
              {activeTool === 'stickers' && (
                <div className="flex items-center gap-3 overflow-x-auto no-scrollbar">
                  {['4K ULTRA', 'PRO', 'CREATOR', 'VERIFIED', 'NEW RELEASE', 'ARVDOUL'].map((badge) => (
                    <button
                      key={badge}
                      onClick={() => {
                        const newLayer = {
                          id: `layer-sticker-${Date.now()}`,
                          name: `Badge: ${badge}`,
                          type: 'sticker',
                          label: badge,
                          x: 50,
                          y: 50,
                          visible: true,
                          locked: false,
                          opacity: 100,
                        };
                        setLayers((prev) => [newLayer, ...prev]);
                        setSelectedLayerId(newLayer.id);
                        toast.success(`Badge "${badge}" added`);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-purple-600/30 to-indigo-600/30 border border-purple-500/40 text-xs font-black tracking-wider text-purple-200 hover:brightness-125 transition"
                    >
                      {badge}
                    </button>
                  ))}
                </div>
              )}

              {/* Frames Tool */}
              {activeTool === 'frames' && (
                <div className="flex items-center gap-3 overflow-x-auto no-scrollbar py-1">
                  {[
                    { id: 'none', label: 'None' },
                    { id: 'neon', label: 'Neon Glow' },
                    { id: 'cinematic', label: 'Cinematic Bars' },
                    { id: 'minimal', label: 'Studio Minimal' },
                    { id: 'cyber', label: 'Cyber Corners' },
                    { id: 'vintage', label: 'Vintage Film' },
                  ].map((frame) => (
                    <button
                      key={frame.id}
                      onClick={() => {
                        setActiveFrame(frame.id);
                        toast.success(`Frame: ${frame.label}`);
                      }}
                      className={cn(
                        'px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all',
                        activeFrame === frame.id
                          ? 'bg-purple-600 text-white shadow-lg'
                          : 'bg-white/[0.06] text-white/70 hover:bg-white/[0.12] hover:text-white'
                      )}
                    >
                      {frame.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Effects Tool */}
              {activeTool === 'effects' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Vignette Edge</span>
                      <span className="font-mono text-purple-400">{adjustments.vignette}%</span>
                    </div>
                    <input aria-label="Vignette Edge"
                      type="range"
                      min="0"
                      max="100"
                      value={adjustments.vignette}
                      onChange={(e) => setAdjustments((a) => ({ ...a, vignette: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Warmth & Glow</span>
                      <span className="font-mono text-purple-400">{adjustments.warmth}%</span>
                    </div>
                    <input aria-label="Warmth &amp; Glow"
                      type="range"
                      min="0"
                      max="100"
                      value={adjustments.warmth}
                      onChange={(e) => setAdjustments((a) => ({ ...a, warmth: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between font-semibold mb-1">
                      <span>Gaussian Blur</span>
                      <span className="font-mono text-purple-400">{adjustments.blur}px</span>
                    </div>
                    <input aria-label="Gaussian Blur"
                      type="range"
                      min="0"
                      max="20"
                      value={adjustments.blur}
                      onChange={(e) => setAdjustments((a) => ({ ...a, blur: Number(e.target.value) }))}
                      className="w-full accent-purple-500 cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* More Operations Tool (Transforms & Actions) */}
              {activeTool === 'more' && (
                <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  <button
                    onClick={() => {
                      setOrientation((o) => ({ ...o, flipH: !o.flipH }));
                      toast.info('Flipped horizontally');
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-white whitespace-nowrap transition"
                  >
                    ⇄ Flip Horizontal
                  </button>
                  <button
                    onClick={() => {
                      setOrientation((o) => ({ ...o, flipV: !o.flipV }));
                      toast.info('Flipped vertically');
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-white whitespace-nowrap transition"
                  >
                    ⇅ Flip Vertical
                  </button>
                  <button
                    onClick={() => {
                      setOrientation((o) => ({ ...o, rotate: (o.rotate + 90) % 360 }));
                      toast.info(`Rotated to ${(orientation.rotate + 90) % 360}°`);
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold text-white whitespace-nowrap transition"
                  >
                    ↻ Rotate 90°
                  </button>
                  <button
                    onClick={() => {
                      setOrientation({ flipH: false, flipV: false, rotate: 0 });
                      setActiveFrame('none');
                      toast.info('Transformations reset');
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/30 text-xs font-semibold whitespace-nowrap transition"
                  >
                    Reset Transforms
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ========================================================
          3. MULTI-PHOTO FILMSTRIP CAROUSEL (EXACT IMAGE 3 SPEC)
          + Add | Thumbnail 1 | Thumbnail 2 (Active with Purple Glow) | Thumbnail 3 | Thumbnail 4
      ======================================================== */}
      <div className="px-3 sm:px-6 py-2.5 bg-[#03071B]/95 border-t border-white/[0.08] flex items-center gap-3 overflow-x-auto no-scrollbar shrink-0">
        {/* + Add Button */}
        <button
          onClick={() => fileInputRef.current?.click()}
          aria-label="Add Photo"
          className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-dashed border-white/20 flex flex-col items-center justify-center gap-1 text-white/70 hover:text-white transition-all active:scale-95 shrink-0"
        >
          <Plus className="w-4 h-4 sm:w-5 sm:h-5 text-purple-400" />
          <span className="text-[10px] font-bold">Add</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleAddPhoto}
          className="hidden"
        />

        {/* Thumbnail Filmstrip with Numbers (1, 2, 3, 4...) */}
        {photos.map((p) => {
          const isActive = p.id === activePhotoId;

          return (
            <button
              type="button"
              key={p.id}
              onClick={() => {
                setActivePhotoId(p.id);
                toast.info(`Switched to Image ${p.num}`);
              }}
              aria-label={`Select Canvas ${p.name}`}
              className={cn(
                'relative w-14 h-14 sm:w-16 sm:h-16 rounded-2xl overflow-hidden cursor-pointer transition-all duration-200 shrink-0 group text-left',
                isActive
                  ? 'ring-2 ring-purple-500 ring-offset-2 ring-offset-[#03071B] shadow-[0_0_16px_rgba(139,30,243,0.7)] scale-105'
                  : 'opacity-70 hover:opacity-100 border border-white/[0.1]'
              )}
            >
              <LazyImage src={p.url} alt={p.name} className="w-full h-full object-cover" />

              {/* Number Badge (1, 2, 3...) in top left corner */}
              <div
                className={cn(
                  'absolute top-1 left-1 w-4 h-4 rounded-md flex items-center justify-center text-[10px] font-black shadow-md',
                  isActive ? 'bg-purple-600 text-white' : 'bg-black/70 text-white/80'
                )}
              >
                {p.num}
              </div>
            </button>
          );
        })}
      </div>

      {/* ========================================================
          4. CATEGORY NAVIGATION PILLS (EXACT IMAGE 3 SPEC)
          Favorites | All Tools (Active) | AI Tools (NEW) | Adjust | Draw | Filters
      ======================================================== */}
      <div className="px-3 sm:px-6 py-2 bg-[#03071B]/95 border-t border-white/[0.05] flex items-center gap-2 overflow-x-auto no-scrollbar shrink-0">
        {CATEGORIES.map((cat) => {
          const isActive = activeCategory === cat.id;

          return (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={cn(
                'px-4 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5',
                isActive
                  ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-[0_0_12px_rgba(139,30,243,0.4)]'
                  : 'bg-white/[0.05] text-white/70 hover:bg-white/[0.1] hover:text-white'
              )}
            >
              <span>{cat.label}</span>
              {cat.isNew && (
                <span className="text-[9px] font-black px-1.5 py-0.2 rounded-full bg-gradient-to-r from-red-500 to-pink-500 text-white shadow-sm animate-pulse">
                  NEW
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ========================================================
          5. 10-TOOL GRID (2 ROWS × 5 COLUMNS) (EXACT IMAGE 3 SPEC)
          Row 1: Crop | Adjust | Filters | Text | Draw
          Row 2: Stickers | Frames | Effects | AI Enhance | More
      ======================================================== */}
      <div className="px-3 sm:px-6 py-2.5 bg-[#03071B]/95 border-t border-white/[0.06] overflow-x-auto shrink-0">
        <div className="flex flex-wrap sm:grid sm:grid-cols-5 gap-2 sm:gap-3 max-w-4xl mx-auto justify-center">
          {filteredTools.map((tool) => {
            const Icon = tool.icon;
            const isToolActive = activeTool === tool.id;

            return (
              <button
                key={tool.id}
                onClick={() => {
                  if (tool.id === 'ai-enhance') {
                    handleAiAction('AI Enhance');
                  } else {
                    setActiveTool((prev) => (prev === tool.id ? null : tool.id));
                  }
                }}
                className={cn(
                  'flex flex-col items-center justify-center p-2 rounded-2xl transition-all duration-200 active:scale-95 group',
                  isToolActive
                    ? 'bg-gradient-to-br from-purple-600/40 to-indigo-600/40 border border-purple-500/80 text-white shadow-[0_0_15px_rgba(139,30,243,0.4)]'
                    : 'bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-white/70 hover:text-white'
                )}
              >
                <div className="w-8 h-8 rounded-xl flex items-center justify-center mb-1">
                  <Icon
                    className={cn(
                      'w-5 h-5 transition-transform group-hover:scale-110',
                      tool.isAi ? 'text-purple-400' : 'text-white/80 group-hover:text-white'
                    )}
                  />
                </div>
                <span className="text-[11px] font-semibold tracking-tight truncate w-full text-center">
                  {tool.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ========================================================
          6. BOTTOM STICKY NAVIGATION (IMAGE 3 SPEC)
          Tools (Active) | Presets | History | Compare | Reset
      ======================================================== */}
      <footer className="h-14 px-4 sm:px-8 bg-[#03071B] border-t border-white/[0.08] flex items-center justify-around z-30 shrink-0">
        {BOTTOM_NAV_TABS.map((tab) => {
          const isActive = bottomNavTab === tab.id;
          const Icon = tab.icon;

          return (
            <button
              key={tab.id}
              onClick={() => {
                setBottomNavTab(tab.id);
                if (tab.id === 'compare') {
                  setIsComparing((c) => !c);
                  toast.info(isComparing ? 'Exit comparison' : 'Split-screen comparison active');
                } else if (tab.id === 'reset') {
                  handleReset();
                } else if (tab.id === 'presets') {
                  setActiveTool('filters');
                } else if (tab.id === 'history') {
                  toast.info(`History: ${historyIndex + 1} / ${history.length} snapshots`);
                } else if (tab.id === 'tools') {
                  setActiveTool(null);
                }
              }}
              className={cn(
                'flex flex-col items-center justify-center gap-1 transition-all group relative',
                isActive || (tab.id === 'compare' && isComparing)
                  ? 'text-purple-400 font-bold'
                  : 'text-white/50 hover:text-white'
              )}
            >
              <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="text-[10px] tracking-tight">{tab.label}</span>
              {(isActive || (tab.id === 'compare' && isComparing)) && (
                <div className="w-1.5 h-1.5 rounded-full bg-purple-500 shadow-[0_0_8px_rgba(139,30,243,0.8)]" />
              )}
            </button>
          );
        })}
      </footer>

      {/* ========================================================
          LAYERS MODAL OVERLAY
      ======================================================== */}
      <AnimatePresence>
        {showLayersModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="w-full max-w-sm rounded-3xl bg-[#0F1738] border border-white/20 shadow-2xl p-4 flex flex-col gap-3"
            >
              <div className="flex items-center justify-between pb-2 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-purple-400" />
                  <span className="text-sm font-bold text-white">Project Layers ({layers.length})</span>
                </div>
                <button
                  onClick={() => setShowLayersModal(false)}
                  className="p-1 rounded-full hover:bg-white/10 text-white/60 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
                {layers.map((l) => (
                  <div
                    key={l.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedLayerId(l.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelectedLayerId(l.id); }}
                    className={cn(
                      'p-2.5 rounded-xl border flex items-center justify-between cursor-pointer transition',
                      selectedLayerId === l.id
                        ? 'bg-purple-600/25 border-purple-500 text-white'
                        : 'bg-white/5 hover:bg-white/10 border-white/5 text-slate-300'
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {l.type === 'text' ? (
                        <Type className="w-4 h-4 text-purple-400 shrink-0" />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-blue-400 shrink-0" />
                      )}
                      <span className="text-xs font-semibold truncate">{l.name}</span>
                    </div>

                    <div className="flex items-center gap-1 text-slate-400">
                      <button
                        type="button"
                        aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setLayers((prev) =>
                            prev.map((item) => (item.id === l.id ? { ...item, visible: !item.visible } : item))
                          );
                        }}
                        className="p-1 rounded hover:text-white"
                      >
                        {l.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-red-400" />}
                      </button>
                      {l.type !== 'image' && (
                        <button
                          type="button"
                          aria-label={`Delete ${l.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setLayers((prev) => prev.filter((item) => item.id !== l.id));
                            toast.info('Layer deleted');
                          }}
                          className="p-1 rounded hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <button
                onClick={() => {
                  const newLayer = {
                    id: `layer-text-${Date.now()}`,
                    name: 'New Text Layer',
                    type: 'text',
                    text: 'NEW HEADLINE',
                    font: 'bebas',
                    fontSize: 56,
                    color: '#FFFFFF',
                    x: 50,
                    y: 50,
                    visible: true,
                    locked: false,
                    opacity: 100,
                  };
                  setLayers((prev) => [newLayer, ...prev]);
                  setSelectedLayerId(newLayer.id);
                  toast.success('Text layer created');
                }}
                className="w-full py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-bold text-white transition"
              >
                + Add New Layer
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
