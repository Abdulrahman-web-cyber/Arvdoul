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
import { BRAND_GRADIENT, tokens } from '../../design-system/tokens.js';
import { ChevronLeft, Undo2, Redo2, Layers, Sparkles, ChevronDown, Crop, Sliders, Sparkle, Zap, Minus, Plus, Maximize2, Image as ImageIcon, Type, Pencil, Smile, Square, MoreHorizontal, Columns, RotateCcw, Clock, SlidersHorizontal, Download, Eye, EyeOff, Trash2, X } from "lucide-react";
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
  { id: 'enhance', label: 'Enhance' },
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
  { id: 'auto-enhance', label: 'Auto Enhance', icon: Sparkles, isEnhance: true },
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
  const isDark = theme !== 'light';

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
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const [selectedLayerId, setSelectedLayerId] = useState('layer-bg');
  const [showLayersModal, setShowLayersModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);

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
        return GRID_TOOLS.filter((t) => ['crop', 'adjust', 'filters', 'text', 'auto-enhance'].includes(t.id));
      case 'enhance':
        return GRID_TOOLS.filter((t) => t.isEnhance || ['effects', 'adjust'].includes(t.id));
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
    e.target.value = '';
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

  const handleAutoEnhance = useCallback(() => {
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
  }, [layers, pushState]);

  const handleQuickAddText = useCallback(() => {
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
    const nextLayers = [newLayer, ...layersRef.current];
    setLayers(nextLayers);
    setSelectedLayerId(newLayer.id);
    setActiveTool('text');
    pushState(adjustments, activeFilter, nextLayers);
    toast.success('Text layer added — drag it or use arrow keys to position');
  }, [adjustments, activeFilter, pushState]);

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

  // Keyboard shortcuts: Escape closes modals/drawer, Ctrl/Cmd+Z/Y undo/redo, arrows nudge active layer
  const shortcutsRef = useRef({});
  shortcutsRef.current = {
    showHistoryModal,
    showLayersModal,
    activeTool,
    selectedLayerId,
    adjustments,
    activeFilter,
    handleUndo,
    handleRedo,
    pushState,
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      const S = shortcutsRef.current;
      if (e.key === 'Escape') {
        if (S.showHistoryModal) { setShowHistoryModal(false); return; }
        if (S.showLayersModal) { setShowLayersModal(false); return; }
        if (S.activeTool) { setActiveTool(null); return; }
      }
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;

      const cmd = e.ctrlKey || e.metaKey;
      if (cmd && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) S.handleRedo();
        else S.handleUndo();
        return;
      }
      if (cmd && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        S.handleRedo();
        return;
      }

      if (S.showHistoryModal || S.showLayersModal) return;

      const selected = layersRef.current.find((l) => l.id === S.selectedLayerId && !l.locked);
      if (!selected) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selected.type !== 'image') {
          e.preventDefault();
          const next = layersRef.current.filter((l) => l.id !== selected.id);
          setLayers(next);
          setSelectedLayerId('layer-bg');
          S.pushState(S.adjustments, S.activeFilter, next);
          toast.info('Layer deleted');
        }
        return;
      }

      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const next = layersRef.current.map((l) =>
          l.id === selected.id
            ? {
                ...l,
                x: Number(Math.min(95, Math.max(5, (l.x ?? 50) + dx)).toFixed(1)),
                y: Number(Math.min(95, Math.max(5, (l.y ?? 50) + dy)).toFixed(1)),
              }
            : l
        );
        layersRef.current = next;
        setLayers(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex flex-col select-none overflow-hidden font-sans transition-colors',
        isDark ? 'bg-[#03071B] text-white' : 'bg-[#F6F8FC] text-slate-900'
      )}
    >
      {/* 1. TOP APP BAR */}
      <header
        className={cn(
          'h-14 sm:h-16 px-3 sm:px-6 border-b flex items-center justify-between gap-2 z-30 shrink-0 backdrop-blur-xl transition-colors',
          isDark ? 'bg-[#03071B]/95 border-white/[0.08]' : 'bg-white/95 border-slate-200 shadow-sm'
        )}
      >
        {/* Left: Back Arrow + 4K Badge */}
        <div className="flex items-center gap-2.5 sm:gap-4">
          <button
            type="button"
            onClick={() => navigate(-1)}
            aria-label="Back"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full border flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark
                ? 'bg-white/[0.07] hover:bg-white/[0.14] border-white/[0.1] text-white'
                : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-800'
            )}
          >
            <ChevronLeft className="w-5 h-5" />
          </button>

          <div
            className={cn(
              'flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-full border',
              isDark ? 'bg-white/[0.06] border-white/[0.1]' : 'bg-slate-100 border-slate-200'
            )}
          >
            <span
              className="text-[10px] sm:text-xs font-black tracking-wider px-1.5 py-0.5 rounded text-white shadow-sm"
              style={{ background: BRAND_GRADIENT }}
            >
              4K
            </span>
            <span
              className={cn(
                'text-[11px] sm:text-xs font-mono tabular-nums font-bold tracking-tight',
                isDark ? 'text-slate-200' : 'text-slate-700'
              )}
            >
              3840 × 2160
            </span>
          </div>
        </div>

        {/* Center: Undo + Redo + Zoom readout */}
        <div className="flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={historyIndex === 0}
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              historyIndex > 0
                ? isDark
                  ? 'bg-white/[0.07] hover:bg-white/[0.15] text-white active:scale-95'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800 active:scale-95'
                : isDark
                ? 'bg-white/[0.03] text-white/30 cursor-not-allowed'
                : 'bg-slate-100/60 text-slate-300 cursor-not-allowed'
            )}
          >
            <Undo2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleRedo}
            disabled={historyIndex >= history.length - 1}
            aria-label="Redo"
            title="Redo (Ctrl+Y)"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              historyIndex < history.length - 1
                ? isDark
                  ? 'bg-white/[0.07] hover:bg-white/[0.15] text-white active:scale-95'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800 active:scale-95'
                : isDark
                ? 'bg-white/[0.03] text-white/30 cursor-not-allowed'
                : 'bg-slate-100/60 text-slate-300 cursor-not-allowed'
            )}
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <div
            className={cn(
              'hidden sm:flex items-center px-2.5 py-1 rounded-full border text-[11px] font-mono tabular-nums',
              isDark ? 'bg-white/[0.05] border-white/[0.08] text-white/80' : 'bg-slate-100 border-slate-200 text-slate-700'
            )}
          >
            {zoomLevel}%
          </div>
        </div>

        {/* Right: Color Histogram + Export/Apply Button */}
        <div className="flex items-center gap-2 sm:gap-3">
          <div
            className={cn(
              'hidden xs:flex w-16 sm:w-20 h-8 rounded-lg border p-1 items-center justify-center overflow-hidden shadow-inner',
              isDark ? 'bg-black/50 border-white/[0.1]' : 'bg-slate-900 border-slate-300'
            )}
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

          <button
            type="button"
            onClick={handleExport}
            disabled={isExporting}
            className="min-h-[44px] px-3.5 sm:px-5 py-2 rounded-full text-white text-xs sm:text-sm font-bold tracking-wide shadow-sm hover:brightness-110 active:scale-95 transition-all flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
            style={{ background: BRAND_GRADIENT }}
          >
            <Download className="w-4 h-4" />
            <span>{returnTo ? 'Use Cover' : 'Export'}</span>
          </button>
        </div>
      </header>

      {/* 2. MAIN WORKSPACE / CANVAS STAGE */}
      <div
        className={cn(
          'relative flex-1 flex flex-col items-center justify-center px-3 sm:px-20 py-3 sm:py-4 overflow-hidden transition-colors',
          isDark ? 'bg-[#04081E]' : 'bg-[#E8EDF6]'
        )}
      >
        {isDark && (
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_#0c143d_0%,_#03071B_70%)] pointer-events-none" />
        )}

        {/* Compact Mobile Quick Bar (prevents floating side rails from covering artwork on < 640px screens) */}
        <div className="sm:hidden relative z-30 w-full flex items-center justify-center gap-1.5 pb-2">
          <button
            type="button"
            onClick={() => setShowLayersModal((s) => !s)}
            className={cn(
              'min-h-[44px] px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-[#080F2E]/90 border-white/15 text-white' : 'bg-white border-slate-200 text-slate-800 shadow-sm'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            <span className="tabular-nums">Layers ({layers.length})</span>
          </button>
          <button
            type="button"
            onClick={handleQuickAddText}
            className={cn(
              'min-h-[44px] px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-[#080F2E]/90 border-white/15 text-white' : 'bg-white border-slate-200 text-slate-800 shadow-sm'
            )}
          >
            <Type className="w-3.5 h-3.5" />
            <span>+ Text</span>
          </button>
          <button
            type="button"
            onClick={handleAutoEnhance}
            className={cn(
              'min-h-[44px] px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-[#080F2E]/90 border-white/15 text-arvdoul-purple-400' : 'bg-white border-slate-200 text-arvdoul-purple-700 shadow-sm'
            )}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Auto</span>
          </button>
          <button
            type="button"
            onClick={() => setIsComparing((c) => !c)}
            aria-pressed={isComparing}
            className={cn(
              'min-h-[44px] px-3 rounded-full border text-xs font-semibold flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isComparing
                ? 'bg-arvdoul-gradient border-transparent text-white'
                : isDark
                ? 'bg-[#080F2E]/90 border-white/15 text-white'
                : 'bg-white border-slate-200 text-slate-800 shadow-sm'
            )}
          >
            <Columns className="w-3.5 h-3.5" />
            <span>Split</span>
          </button>
        </div>

        {/* Center Canvas Frame */}
        <div className="flex-1 w-full flex items-center justify-center min-h-0">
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
                const nextLayers = layersRef.current.map((l) =>
                  l.id === dragId ? { ...l, x: Number(xPct.toFixed(1)), y: Number(yPct.toFixed(1)) } : l
                );
                layersRef.current = nextLayers;
                setLayers(nextLayers);
              }
            }}
            onPointerUp={() => {
              if (draggingCompare) setDraggingCompare(false);
              if (draggingLayerRef.current) {
                draggingLayerRef.current = null;
                pushState(adjustments, activeFilter, layersRef.current);
              }
            }}
            onPointerCancel={() => {
              if (draggingCompare) setDraggingCompare(false);
              draggingLayerRef.current = null;
            }}
            onPointerLeave={() => {
              if (draggingCompare) setDraggingCompare(false);
              if (draggingLayerRef.current) {
                draggingLayerRef.current = null;
                pushState(adjustments, activeFilter, layersRef.current);
              }
            }}
            className={cn(
              'relative w-full max-w-3xl aspect-[16/10] sm:aspect-[16/9] rounded-2xl sm:rounded-3xl overflow-hidden border transition-transform duration-200 bg-black',
              isDark
                ? 'border-white/[0.12] shadow-[0_24px_70px_rgba(0,0,0,0.85)]'
                : 'border-slate-300 shadow-[0_20px_50px_rgba(15,23,42,0.22)]',
              cropAspect === '1:1' && 'max-w-md aspect-square',
              cropAspect === '9:16' && 'max-w-[260px] aspect-[9/16]',
              cropAspect === '4:3' && 'max-w-2xl aspect-[4/3]',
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
              <div className="absolute inset-0 border-4 border-arvdoul-purple ring-2 ring-inset ring-cyan-400/70 pointer-events-none rounded-xl" />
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

            {/* Dynamic Layers (Text & Stickers) — pointer-draggable + arrow-key nudged */}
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
                      aria-label={`Text layer: ${layer.text}`}
                      onPointerDown={(e) => {
                        if (layer.locked || activeTool === 'draw') return;
                        e.stopPropagation();
                        setSelectedLayerId(layer.id);
                        draggingLayerRef.current = layer.id;
                      }}
                      onClick={() => setSelectedLayerId(layer.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter') setSelectedLayerId(layer.id); }}
                      className="absolute cursor-move z-10 select-none group touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500 rounded-lg"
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
                          selectedLayerId === layer.id ? 'border-arvdoul-purple/90 bg-black/25' : 'border-transparent'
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
                      aria-label={`Badge layer: ${layer.label}`}
                      onPointerDown={(e) => {
                        if (layer.locked || activeTool === 'draw') return;
                        e.stopPropagation();
                        setSelectedLayerId(layer.id);
                        draggingLayerRef.current = layer.id;
                      }}
                      onClick={() => setSelectedLayerId(layer.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter') setSelectedLayerId(layer.id); }}
                      className="absolute cursor-move z-10 select-none touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500 rounded-full"
                      style={{
                        left: `${layer.x}%`,
                        top: `${layer.y}%`,
                        transform: 'translate(-50%, -50%)',
                        opacity: layer.opacity / 100,
                      }}
                    >
                      <div
                        className={cn(
                          'px-3.5 py-1.5 rounded-full text-white text-xs font-black tracking-widest shadow-xl border',
                          selectedLayerId === layer.id ? 'border-white ring-2 ring-arvdoul-purple' : 'border-white/25'
                        )}
                        style={{ background: BRAND_GRADIENT }}
                      >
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
                <div className="absolute top-1/2 -translate-y-1/2 -left-3 w-6 h-6 rounded-full bg-white shadow-lg flex items-center justify-center z-30">
                  <span className="w-3 h-0.5 bg-gray-700 rounded-full" />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* LEFT FLOATING PILL TOOLBAR (Desktop/Tablet) */}
        <div
          className={cn(
            'hidden sm:flex absolute left-4 lg:left-6 top-1/2 -translate-y-1/2 z-30 flex-col items-center gap-2 p-1.5 rounded-full backdrop-blur-2xl border shadow-2xl',
            isDark ? 'bg-black/65 border-white/[0.12]' : 'bg-white/95 border-slate-200'
          )}
        >
          <button
            type="button"
            onClick={() => setShowLayersModal((s) => !s)}
            aria-label="Layers"
            title="Layers"
            className={cn(
              'relative min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-white/[0.08] hover:bg-white/[0.16] text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
            )}
          >
            <Layers className="w-5 h-5" />
            <span
              className={cn(
                'absolute -top-1 -right-1 w-4 h-4 rounded-full text-white text-[9px] font-black tabular-nums flex items-center justify-center ring-2 shadow-md',
                isDark ? 'ring-black' : 'ring-white'
              )}
              style={{ background: BRAND_GRADIENT }}
            >
              {layers.length}
            </span>
          </button>

          <button
            type="button"
            onClick={handleAutoEnhance}
            aria-label="Auto Enhance"
            title="Auto Enhance"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-white/[0.08] hover:bg-white/[0.16] text-arvdoul-purple-400' : 'bg-slate-100 hover:bg-slate-200 text-arvdoul-purple-600'
            )}
          >
            <Sparkles className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={handleQuickAddText}
            aria-label="Add Text Layer"
            title="Add Text Layer"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'bg-white/[0.08] hover:bg-white/[0.16] text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
            )}
          >
            <Type className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setIsComparing((c) => !c)}
            aria-label="Toggle Original Comparison"
            aria-pressed={isComparing}
            title="Before / After Comparison"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isComparing
                ? 'bg-arvdoul-gradient text-white shadow-sm'
                : isDark
                ? 'bg-white/[0.08] hover:bg-white/[0.16] text-emerald-400'
                : 'bg-slate-100 hover:bg-slate-200 text-emerald-600'
            )}
          >
            <Columns className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setActiveTool((prev) => (prev === 'more' ? null : 'more'))}
            aria-label="More Quick Tools"
            title="Rotate & Flip"
            className={cn(
              'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              activeTool === 'more'
                ? 'bg-arvdoul-gradient text-white'
                : isDark
                ? 'hover:bg-white/[0.1] text-white/70 hover:text-white'
                : 'hover:bg-slate-100 text-slate-600 hover:text-slate-900'
            )}
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>

        {/* RIGHT FLOATING PILL TOOLBAR (Desktop/Tablet) */}
        <div
          className={cn(
            'hidden sm:flex absolute right-4 lg:right-6 top-1/2 -translate-y-1/2 z-30 flex-col items-center gap-2 p-1.5 rounded-full backdrop-blur-2xl border shadow-2xl',
            isDark ? 'bg-black/65 border-white/[0.12]' : 'bg-white/95 border-slate-200'
          )}
        >
          {[
            { id: 'crop', label: 'Crop', icon: Crop },
            { id: 'adjust', label: 'Adjust', icon: Sliders },
            { id: 'filters', label: 'Filters', icon: Sparkle },
            { id: 'effects', label: 'Effects', icon: Zap },
          ].map(({ id, label, icon: RailIcon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTool((prev) => (prev === id ? null : id))}
              aria-label={label}
              aria-pressed={activeTool === id}
              title={label}
              className={cn(
                'min-w-[44px] min-h-[44px] w-11 h-11 rounded-full flex items-center justify-center transition-all active:scale-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                activeTool === id
                  ? 'bg-arvdoul-gradient text-white shadow-sm'
                  : isDark
                  ? 'bg-white/[0.08] hover:bg-white/[0.16] text-white'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
              )}
            >
              <RailIcon className="w-5 h-5" />
            </button>
          ))}
        </div>

        {/* ZOOM CONTROLLER — Docked cleanly below canvas so it never overlaps artwork */}
        <div
          className={cn(
            'mt-2 sm:mt-3 z-30 flex items-center gap-1 px-3 py-1 rounded-full backdrop-blur-2xl border shadow-xl shrink-0',
            isDark ? 'bg-black/70 border-white/[0.12] text-white' : 'bg-white/95 border-slate-200 text-slate-800'
          )}
        >
          <button
            type="button"
            onClick={() => setZoomLevel((z) => Math.max(25, z - 15))}
            aria-label="Zoom Out"
            className={cn(
              'min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'hover:bg-white/[0.12] text-white/80 hover:text-white' : 'hover:bg-slate-100 text-slate-700'
            )}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>

          <span className="text-xs font-mono tabular-nums font-bold tracking-tight min-w-[44px] text-center">
            {zoomLevel}%
          </span>

          <button
            type="button"
            onClick={() => setZoomLevel((z) => Math.min(250, z + 15))}
            aria-label="Zoom In"
            className={cn(
              'min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'hover:bg-white/[0.12] text-white/80 hover:text-white' : 'hover:bg-slate-100 text-slate-700'
            )}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          <div className={cn('w-px h-4', isDark ? 'bg-white/20' : 'bg-slate-300')} />

          <button
            type="button"
            onClick={() => setZoomLevel(100)}
            aria-label="Fit to Screen"
            title="Reset Zoom to 100%"
            className={cn(
              'min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
              isDark ? 'hover:bg-white/[0.12] text-white/80 hover:text-white' : 'hover:bg-slate-100 text-slate-700'
            )}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ACTIVE TOOL DRAWER / SUB-PANEL */}
      <AnimatePresence>
        {activeTool && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className={cn(
              'border-t px-4 sm:px-8 py-3.5 z-30 overflow-hidden shadow-2xl',
              isDark ? 'bg-[#05081E]/95 border-white/[0.08]' : 'bg-white border-slate-200'
            )}
          >
            <div className="max-w-4xl mx-auto">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-black uppercase tracking-wider text-arvdoul-purple-400">
                  {activeTool.replace('-', ' ')} Controls
                </span>
                <button
                  type="button"
                  aria-label="Close tool controls"
                  onClick={() => setActiveTool(null)}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                    isDark ? 'hover:bg-white/10 text-white/60 hover:text-white' : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Crop Aspect Tool */}
              {activeTool === 'crop' && (
                <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  {[
                    { id: '16:9', label: '16:9' },
                    { id: '9:16', label: '9:16' },
                    { id: '1:1', label: '1:1' },
                    { id: '4:3', label: '4:3' },
                    { id: 'free', label: 'Free' },
                  ].map((aspect) => (
                    <button
                      type="button"
                      key={aspect.id}
                      aria-pressed={cropAspect === aspect.id}
                      onClick={() => {
                        setCropAspect(aspect.id);
                        toast.success(`Crop aspect ratio: ${aspect.label}`);
                      }}
                      className={cn(
                        'min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        cropAspect === aspect.id
                          ? 'bg-arvdoul-gradient text-white shadow-md'
                          : isDark
                          ? 'bg-white/[0.06] text-white/80 hover:bg-white/[0.12]'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      )}
                    >
                      {aspect.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Adjust Sliders */}
              {activeTool === 'adjust' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                  <div>
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Brightness</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.brightness}%</span>
                    </div>
                    <input
                      aria-label="Brightness"
                      type="range"
                      min="50"
                      max="150"
                      value={adjustments.brightness}
                      onChange={(e) => setAdjustments((a) => ({ ...a, brightness: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Contrast</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.contrast}%</span>
                    </div>
                    <input
                      aria-label="Contrast"
                      type="range"
                      min="50"
                      max="180"
                      value={adjustments.contrast}
                      onChange={(e) => setAdjustments((a) => ({ ...a, contrast: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Saturation</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.saturation}%</span>
                    </div>
                    <input
                      aria-label="Saturation"
                      type="range"
                      min="0"
                      max="200"
                      value={adjustments.saturation}
                      onChange={(e) => setAdjustments((a) => ({ ...a, saturation: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* Filters Carousel */}
              {activeTool === 'filters' && (
                <div className="flex items-center gap-3 overflow-x-auto no-scrollbar py-1">
                  {FILTER_PRESETS.map((preset) => (
                    <button
                      type="button"
                      key={preset.id}
                      aria-pressed={activeFilter === preset.id}
                      onClick={() => {
                        setActiveFilter(preset.id);
                        toast.success(`Filter ${preset.name} applied`);
                      }}
                      className={cn(
                        'min-h-[44px] flex flex-col items-center gap-1.5 p-2 rounded-xl border transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        activeFilter === preset.id
                          ? 'border-arvdoul-purple bg-arvdoul-purple/20 shadow-xs'
                          : isDark
                          ? 'border-white/10 hover:border-white/25 bg-white/[0.04]'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50'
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
                      <span className={cn('text-[10px] font-bold', isDark ? 'text-slate-200' : 'text-slate-700')}>
                        {preset.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Text Typography formatting */}
              {activeTool === 'text' && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                    {FONT_OPTIONS.map((font) => {
                      const activeFont = layers.find((l) => l.id === selectedLayerId && l.type === 'text')?.font;
                      return (
                        <button
                          type="button"
                          key={font.id}
                          aria-pressed={activeFont === font.id}
                          onClick={() => {
                            setLayers((prev) =>
                              prev.map((l) => (l.id === selectedLayerId ? { ...l, font: font.id } : l))
                            );
                          }}
                          className={cn(
                            'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                            activeFont === font.id
                              ? 'bg-arvdoul-gradient text-white'
                              : isDark
                              ? 'bg-white/[0.06] hover:bg-white/[0.12] text-white'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                          )}
                          style={{ fontFamily: font.family }}
                        >
                          {font.name}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      aria-label="Enter typography text..."
                      type="text"
                      value={layers.find((l) => l.id === selectedLayerId && l.type === 'text')?.text || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLayers((prev) =>
                          prev.map((l) => (l.id === selectedLayerId ? { ...l, text: val } : l))
                        );
                      }}
                      placeholder="Select a text layer or tap + Add Text"
                      className={cn(
                        'min-h-[44px] flex-1 min-w-[160px] border rounded-xl px-3 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        isDark
                          ? 'bg-white/[0.06] border-white/10 text-white placeholder-white/40'
                          : 'bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400'
                      )}
                    />
                    <div className="flex items-center gap-2">
                      <span className={cn('text-[11px] font-medium', isDark ? 'text-white/70' : 'text-slate-600')}>Size</span>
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
                        className="w-24 accent-arvdoul-purple cursor-pointer"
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
                          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer hover:bg-black/10 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                        >
                          <span className="w-6 h-6 rounded-full border border-slate-400/60 block" style={{ backgroundColor: clr }} />
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={handleQuickAddText}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-arvdoul-gradient text-xs font-bold text-white transition cursor-pointer hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                    >
                      + Add Text
                    </button>
                  </div>
                </div>
              )}

              {/* Drawing Tool */}
              {activeTool === 'draw' && (
                <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                  <div className="flex items-center gap-1">
                    <span>Color:</span>
                    {[tokens.color.brand.violet, tokens.color.semantic.error, tokens.color.semantic.success, '#3B82F6', tokens.color.semantic.warning, '#FFFFFF'].map((color) => (
                      <button
                        type="button"
                        key={color}
                        aria-label={`Brush color ${color}`}
                        onClick={() => setDrawColor(color)}
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer hover:bg-black/10 dark:hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                      >
                        <span
                          className={cn(
                            'w-6 h-6 rounded-full border-2 transition block',
                            drawColor === color ? 'border-arvdoul-purple scale-110 shadow-lg' : 'border-slate-400/50'
                          )}
                          style={{ backgroundColor: color }}
                        />
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <span>Brush:</span>
                    <input
                      aria-label="Brush size"
                      type="range"
                      min="2"
                      max="30"
                      value={drawSize}
                      onChange={(e) => setDrawSize(Number(e.target.value))}
                      className="accent-arvdoul-purple cursor-pointer"
                    />
                    <span className="font-mono tabular-nums text-[11px]">{drawSize}px</span>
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
                      className={cn(
                        'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        isDark ? 'bg-white/10 hover:bg-white/15 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                      )}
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
                      className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-500/15 text-rose-500 dark:text-rose-300 border border-rose-500/30 text-xs font-semibold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                    >
                      Clear Drawing
                    </button>
                  </div>
                </div>
              )}

              {/* Stickers & Badges */}
              {activeTool === 'stickers' && (
                <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  {['4K ULTRA', 'PRO', 'CREATOR', 'VERIFIED', 'NEW RELEASE', 'ARVDOUL'].map((badge) => (
                    <button
                      type="button"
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
                        const next = [newLayer, ...layersRef.current];
                        setLayers(next);
                        setSelectedLayerId(newLayer.id);
                        pushState(adjustments, activeFilter, next);
                        toast.success(`Badge "${badge}" added`);
                      }}
                      className={cn(
                        'min-h-[44px] px-4 py-2 rounded-xl border text-xs font-black tracking-wider transition cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        isDark
                          ? 'bg-arvdoul-purple-500/20 border-arvdoul-purple-500/40 text-slate-100 hover:bg-arvdoul-purple-500/30'
                          : 'bg-arvdoul-purple-500/10 border-arvdoul-purple-500/30 text-arvdoul-purple-700 hover:bg-arvdoul-purple-500/20'
                      )}
                    >
                      {badge}
                    </button>
                  ))}
                </div>
              )}

              {/* Frames Tool */}
              {activeTool === 'frames' && (
                <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  {[
                    { id: 'none', label: 'None' },
                    { id: 'neon', label: 'Neon Glow' },
                    { id: 'cinematic', label: 'Cinematic Bars' },
                    { id: 'minimal', label: 'Studio Minimal' },
                    { id: 'cyber', label: 'Cyber Corners' },
                    { id: 'vintage', label: 'Vintage Film' },
                  ].map((frame) => (
                    <button
                      type="button"
                      key={frame.id}
                      aria-pressed={activeFrame === frame.id}
                      onClick={() => {
                        setActiveFrame(frame.id);
                        toast.success(`Frame: ${frame.label}`);
                      }}
                      className={cn(
                        'min-h-[44px] px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                        activeFrame === frame.id
                          ? 'bg-arvdoul-gradient text-white shadow-lg'
                          : isDark
                          ? 'bg-white/[0.06] text-white/80 hover:bg-white/[0.12]'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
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
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Vignette Edge</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.vignette}%</span>
                    </div>
                    <input
                      aria-label="Vignette Edge"
                      type="range"
                      min="0"
                      max="100"
                      value={adjustments.vignette}
                      onChange={(e) => setAdjustments((a) => ({ ...a, vignette: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Warmth & Glow</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.warmth}%</span>
                    </div>
                    <input
                      aria-label="Warmth & Glow"
                      type="range"
                      min="0"
                      max="100"
                      value={adjustments.warmth}
                      onChange={(e) => setAdjustments((a) => ({ ...a, warmth: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between font-semibold mb-1 tabular-nums">
                      <span>Gaussian Blur</span>
                      <span className="font-mono text-arvdoul-purple-400">{adjustments.blur}px</span>
                    </div>
                    <input
                      aria-label="Gaussian Blur"
                      type="range"
                      min="0"
                      max="20"
                      value={adjustments.blur}
                      onChange={(e) => setAdjustments((a) => ({ ...a, blur: Number(e.target.value) }))}
                      className="w-full accent-arvdoul-purple cursor-pointer"
                    />
                  </div>
                </div>
              )}

              {/* More Operations Tool (Transforms & Actions) */}
              {activeTool === 'more' && (
                <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setOrientation((o) => ({ ...o, flipH: !o.flipH }));
                      toast.info('Flipped horizontally');
                    }}
                    className={cn(
                      'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                      isDark ? 'bg-white/[0.06] hover:bg-white/[0.12] text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                    )}
                  >
                    Flip Horizontal
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOrientation((o) => ({ ...o, flipV: !o.flipV }));
                      toast.info('Flipped vertically');
                    }}
                    className={cn(
                      'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                      isDark ? 'bg-white/[0.06] hover:bg-white/[0.12] text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                    )}
                  >
                    Flip Vertical
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOrientation((o) => ({ ...o, rotate: (o.rotate + 90) % 360 }));
                      toast.info(`Rotated to ${(orientation.rotate + 90) % 360}°`);
                    }}
                    className={cn(
                      'min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                      isDark ? 'bg-white/[0.06] hover:bg-white/[0.12] text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                    )}
                  >
                    Rotate 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOrientation({ flipH: false, flipV: false, rotate: 0 });
                      setActiveFrame('none');
                      toast.info('Transformations reset');
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-500 dark:text-rose-300 border border-rose-500/30 text-xs font-semibold whitespace-nowrap transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                  >
                    Reset Transforms
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3. MULTI-PHOTO FILMSTRIP CAROUSEL */}
      <div
        className={cn(
          'px-3 sm:px-6 py-2.5 border-t flex items-center gap-3 overflow-x-auto no-scrollbar shrink-0 transition-colors',
          isDark ? 'bg-[#03071B]/95 border-white/[0.08]' : 'bg-white border-slate-200'
        )}
      >
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          aria-label="Add Photo"
          className={cn(
            'w-14 h-14 sm:w-16 sm:h-16 rounded-2xl border border-dashed flex flex-col items-center justify-center gap-1 transition-all active:scale-95 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
            isDark
              ? 'bg-white/[0.04] hover:bg-white/[0.08] border-white/25 text-white/75 hover:text-white'
              : 'bg-slate-50 hover:bg-slate-100 border-slate-300 text-slate-600 hover:text-slate-900'
          )}
        >
          <Plus className="w-4 h-4 sm:w-5 sm:h-5 text-arvdoul-purple-400" />
          <span className="text-[10px] font-bold">Add</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleAddPhoto}
          className="hidden"
        />

        {photos.map((p) => {
          const isActive = p.id === activePhotoId;

          return (
            <button
              type="button"
              key={p.id}
              onClick={() => {
                setActivePhotoId(p.id);
                toast.info(`Switched to ${p.name}`);
              }}
              aria-label={`Select Canvas ${p.name}`}
              aria-pressed={isActive}
              className={cn(
                'relative w-14 h-14 sm:w-16 sm:h-16 rounded-2xl overflow-hidden cursor-pointer transition-all duration-200 shrink-0 group text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                isActive
                  ? isDark
                    ? 'ring-2 ring-arvdoul-purple ring-offset-2 ring-offset-[#03071B] shadow-md scale-105'
                    : 'ring-2 ring-arvdoul-purple ring-offset-2 ring-offset-white shadow-md scale-105'
                  : isDark
                  ? 'opacity-70 hover:opacity-100 border border-white/[0.1]'
                  : 'opacity-80 hover:opacity-100 border border-slate-200'
              )}
            >
              <LazyImage src={p.url} alt={p.name} className="w-full h-full object-cover" />

              <div
                className={cn(
                  'absolute top-1 left-1 w-4 h-4 rounded-md flex items-center justify-center text-[10px] font-black tabular-nums shadow-md',
                  isActive ? 'text-white' : 'bg-black/75 text-white/90'
                )}
                style={isActive ? { background: BRAND_GRADIENT } : undefined}
              >
                {p.num}
              </div>
            </button>
          );
        })}
      </div>

      {/* 4. CATEGORY NAVIGATION */}
      <div
        className={cn(
          'px-3 sm:px-6 py-2 border-t flex items-center gap-2 overflow-x-auto no-scrollbar shrink-0 transition-colors',
          isDark ? 'bg-[#03071B]/95 border-white/[0.05]' : 'bg-slate-50 border-slate-200'
        )}
      >
        {CATEGORIES.map((cat) => {
          const isActive = activeCategory === cat.id;

          return (
            <button
              type="button"
              key={cat.id}
              aria-pressed={isActive}
              onClick={() => setActiveCategory(cat.id)}
              className={cn(
                'min-h-[44px] px-4 rounded-full text-xs font-bold whitespace-nowrap transition-all flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                isActive
                  ? 'text-white shadow-xs'
                  : isDark
                  ? 'bg-white/[0.05] text-white/75 hover:bg-white/[0.1] hover:text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              )}
              style={isActive ? { background: BRAND_GRADIENT } : undefined}
            >
              <span>{cat.label}</span>
            </button>
          );
        })}
      </div>

      {/* 5. 10-TOOL GRID */}
      <div
        className={cn(
          'px-3 sm:px-6 py-2.5 border-t overflow-x-auto shrink-0 transition-colors',
          isDark ? 'bg-[#03071B]/95 border-white/[0.06]' : 'bg-white border-slate-200'
        )}
      >
        <div className="grid grid-cols-5 gap-2 sm:gap-3 max-w-4xl mx-auto">
          {filteredTools.map((tool) => {
            const Icon = tool.icon;
            const isToolActive = activeTool === tool.id;

            return (
              <button
                type="button"
                key={tool.id}
                aria-pressed={isToolActive}
                onClick={() => {
                  if (tool.id === 'auto-enhance') {
                    handleAutoEnhance();
                  } else {
                    setActiveTool((prev) => (prev === tool.id ? null : tool.id));
                  }
                }}
                className={cn(
                  'min-h-[56px] flex flex-col items-center justify-center p-2 rounded-2xl transition-all duration-200 active:scale-95 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                  isToolActive
                    ? isDark
                      ? 'bg-arvdoul-purple/25 border border-arvdoul-purple/75 text-white shadow-xs'
                      : 'bg-arvdoul-purple/10 border border-arvdoul-purple/60 text-arvdoul-purple-700 shadow-xs'
                    : isDark
                    ? 'bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.06] text-white/80 hover:text-white'
                    : 'bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 hover:text-slate-900'
                )}
              >
                <div className="w-7 h-7 rounded-xl flex items-center justify-center mb-1">
                  <Icon
                    className={cn(
                      'w-5 h-5 transition-transform group-hover:scale-110',
                      tool.isEnhance ? 'text-arvdoul-purple-400' : ''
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

      {/* 6. BOTTOM STICKY NAVIGATION */}
      <footer
        className={cn(
          'h-16 px-4 sm:px-8 border-t flex items-center justify-around z-30 shrink-0 transition-colors',
          isDark ? 'bg-[#03071B] border-white/[0.08]' : 'bg-white border-slate-200'
        )}
      >
        {BOTTOM_NAV_TABS.map((tab) => {
          const isActive = bottomNavTab === tab.id;
          const Icon = tab.icon;
          const highlighted = isActive || (tab.id === 'compare' && isComparing) || (tab.id === 'history' && showHistoryModal);

          return (
            <button
              type="button"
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
                  setShowHistoryModal((s) => !s);
                } else if (tab.id === 'tools') {
                  setActiveTool(null);
                  setShowHistoryModal(false);
                }
              }}
              className={cn(
                'min-w-[44px] min-h-[44px] px-3 flex flex-col items-center justify-center gap-1 transition-all group relative cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                highlighted
                  ? 'text-arvdoul-purple-400 font-bold'
                  : isDark
                  ? 'text-white/55 hover:text-white'
                  : 'text-slate-500 hover:text-slate-900'
              )}
            >
              <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="text-[10px] tracking-tight">{tab.label}</span>
              {highlighted && <div className="w-1.5 h-1.5 rounded-full bg-arvdoul-purple" />}
            </button>
          );
        })}
      </footer>

      {/* HISTORY SNAPSHOTS MODAL OVERLAY */}
      <AnimatePresence>
        {showHistoryModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowHistoryModal(false)}
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="thumbnail-history-title"
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              onClick={(e) => e.stopPropagation()}
              className={cn(
                'w-full max-w-sm rounded-3xl border shadow-2xl p-4 flex flex-col gap-3',
                isDark ? 'bg-[#0F1738] border-white/20 text-white' : 'bg-white border-slate-200 text-slate-900'
              )}
            >
              <div className={cn('flex items-center justify-between pb-2 border-b', isDark ? 'border-white/10' : 'border-slate-200')}>
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-arvdoul-purple-400" aria-hidden="true" />
                  <span id="thumbnail-history-title" className="text-sm font-bold tabular-nums">
                    Edit History ({history.length})
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close history"
                  onClick={() => setShowHistoryModal(false)}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                    isDark ? 'hover:bg-white/10 text-white/60 hover:text-white' : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900'
                  )}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-col gap-2 max-h-64 overflow-y-auto pr-1">
                {history.map((snap, idx) => (
                  <button
                    type="button"
                    key={idx}
                    onClick={() => {
                      setAdjustments(snap.adjustments);
                      setActiveFilter(snap.filter);
                      setLayers(snap.layers);
                      setHistoryIndex(idx);
                      setShowHistoryModal(false);
                      toast.success(`Restored snapshot ${idx + 1}`);
                    }}
                    className={cn(
                      'min-h-[44px] p-3 rounded-xl border flex items-center justify-between text-left transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                      idx === historyIndex
                        ? isDark
                          ? 'bg-arvdoul-purple-500/20 border-arvdoul-purple text-white'
                          : 'bg-arvdoul-purple-500/10 border-arvdoul-purple text-arvdoul-purple-700'
                        : isDark
                        ? 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                        : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                    )}
                  >
                    <span className="text-xs font-semibold">
                      {idx === 0 ? 'Initial Canvas' : `Snapshot ${idx}`}
                    </span>
                    <span className={cn('text-[11px] font-mono tabular-nums', isDark ? 'text-white/60' : 'text-slate-500')}>
                      {snap.layers?.length || 1} layers · {snap.filter}
                    </span>
                  </button>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* LAYERS MODAL OVERLAY */}
      <AnimatePresence>
        {showLayersModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setShowLayersModal(false)}
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="thumbnail-layers-title"
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              onClick={(e) => e.stopPropagation()}
              className={cn(
                'w-full max-w-sm rounded-3xl border shadow-2xl p-4 flex flex-col gap-3',
                isDark ? 'bg-[#0F1738] border-white/20 text-white' : 'bg-white border-slate-200 text-slate-900'
              )}
            >
              <div className={cn('flex items-center justify-between pb-2 border-b', isDark ? 'border-white/10' : 'border-slate-200')}>
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-arvdoul-purple-400" aria-hidden="true" />
                  <span id="thumbnail-layers-title" className="text-sm font-bold tabular-nums">
                    Project Layers ({layers.length})
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close layers"
                  onClick={() => setShowLayersModal(false)}
                  className={cn(
                    'min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                    isDark ? 'hover:bg-white/10 text-white/60 hover:text-white' : 'hover:bg-slate-100 text-slate-500 hover:text-slate-900'
                  )}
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
                      'min-h-[48px] p-2.5 rounded-xl border flex items-center justify-between cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500',
                      selectedLayerId === l.id
                        ? isDark
                          ? 'bg-arvdoul-purple-500/20 border-arvdoul-purple text-white'
                          : 'bg-arvdoul-purple-500/10 border-arvdoul-purple text-arvdoul-purple-700'
                        : isDark
                        ? 'bg-white/5 hover:bg-white/10 border-white/10 text-slate-300'
                        : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {l.type === 'text' ? (
                        <Type className="w-4 h-4 text-arvdoul-purple-400 shrink-0" />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-arvdoul-blue shrink-0" />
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
                        className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:text-arvdoul-purple-400 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                      >
                        {l.visible ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4 text-rose-400" />}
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
                          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:text-rose-400 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={handleQuickAddText}
                className="w-full min-h-[44px] py-2.5 rounded-xl bg-arvdoul-gradient text-xs font-bold text-white transition cursor-pointer hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple-500"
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
