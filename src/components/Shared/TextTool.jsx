/**
 * TextTool.jsx - Professional Typography Engine Component
 * @description Provides comprehensive text editing with fonts, effects, and styles
 * @module Shared/TextTool
 * @requires React, framer-motion, lucide-react, prop-types
 */

import { useState, useCallback, useMemo, useRef, useEffect, memo } from "react";
import { useTheme } from '../../context/ThemeContext';
import { tokens } from '../../design-system/tokens.js';
import PropTypes from "prop-types";
import { motion, AnimatePresence } from "framer-motion";
import { Type, Trash2, AlignLeft, AlignCenter, AlignRight, AlignJustify, Bold, Italic, Underline, Strikethrough, Search, ChevronDown, ChevronUp, RotateCw, Sparkles, Plus } from "lucide-react";

/**
 * Popular Google Fonts for quick access
 */
const POPULAR_FONTS = [
  'Poppins',
  'Inter',
  'Roboto',
  'Open Sans',
  'Lato',
  'Montserrat',
  'Oswald',
  'Raleway',
  'Nunito',
  'Playfair Display',
  'Merriweather',
  'Source Sans Pro',
  'Ubuntu',
  'Rubik',
  'Work Sans',
  'Quicksand',
  'Comfortaa',
  'Pacifico',
  'Dancing Script',
  'Abril Fatface',
  'Bebas Neue',
  'Archivo Black',
  'Space Grotesk',
  'Syne',
  'Outfit',
  'Manrope',
  'Plus Jakarta Sans',
  'Sora',
  'Cabin',
  'Figtree',
  'Geist',
];

/**
 * Color palette
 */
const COLOR_PRESETS = [
  '#FFFFFF', '#000000', '#FF0000', '#00FF00', '#0000FF',
  '#FFFF00', '#FF00FF', '#00FFFF', '#FF8800', '#88FF00',
  '#8800FF', '#00FF88', '#FF0088', tokens.color.brand.cyan, '#808080',
  tokens.color.brand.violet, tokens.color.brand.indigo, tokens.color.brand.blue, tokens.color.brand.cyan, '#FF6B6B',
];

/**
 * IconButton component
 */
const IconButton = memo(({
  icon: Icon,
  isActive,
  onClick,
  label,
  disabled = false,
  size = 'md',
}) => {
  const { isDark } = useTheme();
  const sizeClasses = {
    sm: 'min-w-[44px] min-h-[44px]',
    md: 'min-w-[44px] min-h-[44px]',
    lg: 'w-11 h-11',
  };

  return (
    <motion.button
      type="button"
      whileHover={{ scale: 1.1 }}
      whileTap={{ scale: 0.9 }}
      onClick={onClick}
      disabled={disabled}
      className={`
        ${sizeClasses[size]} rounded-lg flex items-center justify-center transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
        ${isActive
          ? 'bg-arvdoul-gradient text-onmedia shadow-lg'
          : isDark
            ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)] hover:bg-white/20 hover:text-onmedia'
            : 'bg-arv-surface-inset text-arv-ink border border-arv-line hover:bg-[var(--arv-surface-pressed)] hover:text-arv-ink'
        }
        ${disabled ? 'opacity-30 cursor-not-allowed' : ''}
      `}
      aria-label={label}
      aria-pressed={isActive}
    >
      <Icon className={size === 'sm' ? 'w-3.5 h-3.5' : size === 'lg' ? 'w-5 h-5' : 'w-4 h-4'} />
    </motion.button>
  );
});

IconButton.displayName = 'IconButton';

IconButton.propTypes = {
  icon: PropTypes.elementType.isRequired,
  isActive: PropTypes.bool,
  onClick: PropTypes.func.isRequired,
  label: PropTypes.string.isRequired,
  disabled: PropTypes.bool,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
};

/**
 * Collapsible section component
 */
const Section = memo(({
  title,
  icon: Icon,
  expanded,
  onToggle,
  children,
  badge,
}) => {
    const { isDark } = useTheme();
  return (
    <div className={`rounded-2xl ${isDark ? 'bg-white/5' : 'bg-black/[0.03]'} border ${isDark ? 'border-white/10' : 'border-arv-line'} overflow-hidden`}>
      <button
        type="button"
        onClick={onToggle}
        className={`min-h-[44px] w-full flex items-center justify-between p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple ${isDark ? 'hover:bg-white/5' : 'hover:bg-black/[0.04]'}`}
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-2">
          {Icon && <Icon className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`} />}
          <span className={`text-sm font-medium ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{title}</span>
          {badge && (
            <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded-full tabular-nums ${isDark ? 'bg-arvdoul-purple/25 text-[var(--arv-brand-violet)]' : 'bg-arvdoul-purple/10 text-arvdoul-purple'}`}>
              {badge}
            </span>
          )}
        </div>
        {expanded ? (
          <ChevronUp className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
        ) : (
          <ChevronDown className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
        )}
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="p-3 pt-0 space-y-3">
              {children}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

Section.displayName = 'Section';

Section.propTypes = {
  title: PropTypes.string.isRequired,
  icon: PropTypes.elementType,
  expanded: PropTypes.bool.isRequired,
  onToggle: PropTypes.func.isRequired,
  children: PropTypes.node,
  badge: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
};

/**
 * Font selector component
 */
const FontSelector = memo(({
  fontFamily,
  onChange,
}) => {
  const { isDark } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const containerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handlePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const filteredFonts = useMemo(() => {
    let fonts = POPULAR_FONTS;
    
    if (searchQuery) {
      fonts = fonts.filter(f => f.toLowerCase().includes(searchQuery.toLowerCase()));
    }
    
    return fonts;
  }, [searchQuery]);

  return (
    <div ref={containerRef} className="relative">
      {/* Selected font display */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label={`Font family: ${fontFamily}`}
        className={`min-h-[44px] w-full flex items-center justify-between p-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 border-white/10 hover:bg-white/15' : 'bg-arv-surface-inset border-arv-line hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)]'} border transition-colors`}
      >
        <span className={`text-sm truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`} style={{ fontFamily }}>
          {fontFamily}
        </span>
        <ChevronDown className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''} ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'}`} />
      </button>

      {/* Font dropdown */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className={`absolute top-full left-0 right-0 mt-2 z-50 rounded-2xl border shadow-2xl overflow-hidden ${isDark ? 'bg-arv-surface-raised border-white/20' : 'bg-white border-arv-line'}`}
          >
            {/* Search */}
            <div className={`p-2 border-b ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
              <div className="relative">
                <Search className={`absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
                <input
                  aria-label="Search fonts..."
                  type="text"
                  placeholder="Search fonts..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className={`min-h-[44px] w-full pl-9 pr-3 py-2 rounded-lg text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 text-onmedia placeholder-white/40' : 'bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted'}`}
                />
              </div>
            </div>

            {/* Font list */}
            <div role="listbox" aria-label="Font options" className="max-h-64 overflow-y-auto">
              {filteredFonts.map((font) => (
                <button
                  type="button"
                  key={font}
                  role="option"
                  aria-selected={fontFamily === font}
                  onClick={() => {
                    onChange(font);
                    setIsOpen(false);
                    setSearchQuery('');
                  }}
                  className={`
                    min-h-[44px] w-full px-4 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-arvdoul-purple
                    ${fontFamily === font
                      ? isDark ? 'bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] font-semibold' : 'bg-arvdoul-purple/10 text-arvdoul-purple font-semibold'
                      : isDark ? 'text-onmedia hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                    }
                  `}
                  style={{ fontFamily: font }}
                >
                  {font}
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

FontSelector.displayName = 'FontSelector';

FontSelector.propTypes = {
  fontFamily: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  fontSize: PropTypes.number,
  onSizeChange: PropTypes.func,
};

/**
 * Main TextTool component
 */
const TextTool = memo(({
  selectedText,
  updateSelectedText,
  handleDeleteText,
  handleQuickAddText,
}) => {
    const { isDark } = useTheme();
  const [quickText, setQuickText] = useState("");
  const [expandedSections, setExpandedSections] = useState({
    text: true,
    style: true,
    effects: false,
  });

  // Toggle section
  const toggleSection = useCallback((section) => {
    setExpandedSections(prev => ({
      ...prev,
      [section]: !prev[section],
    }));
  }, []);

  // Quick add text
  const onQuickAdd = useCallback(() => {
    if (handleQuickAddText && quickText.trim()) {
      handleQuickAddText(quickText.trim());
      setQuickText("");
    }
  }, [quickText, handleQuickAddText]);

  const handleUpdate = useCallback((updates) => {
    updateSelectedText?.(updates);
  }, [updateSelectedText]);

  // Toggle style
  const toggleStyle = useCallback((style) => {
    if (!selectedText) return;
    
    const currentStyle = selectedText.fontStyle || '';
    const currentWeight = selectedText.fontWeight || 'normal';
    
    let newStyle = currentStyle;
    let newWeight = currentWeight;
    
    if (style === 'bold') {
      newWeight = currentWeight === 'bold' ? 'normal' : 'bold';
    } else if (style === 'italic') {
      newStyle = currentStyle.includes('italic') 
        ? currentStyle.replace('italic', '').trim()
        : `${currentStyle} italic`.trim();
    } else if (style === 'underline') {
      newStyle = currentStyle.includes('underline')
        ? currentStyle.replace('underline', '').trim()
        : `${currentStyle} underline`.trim();
    } else if (style === 'strikethrough') {
      newStyle = currentStyle.includes('line-through')
        ? currentStyle.replace('line-through', '').trim()
        : `${currentStyle} line-through`.trim();
    }
    
    updateSelectedText?.({ fontStyle: newStyle, fontWeight: newWeight });
  }, [selectedText, updateSelectedText]);

  // Check if style is active
  const isStyleActive = useCallback((style) => {
    if (!selectedText) return false;
    
    if (style === 'bold') return selectedText.fontWeight === 'bold';
    if (style === 'italic') return selectedText.fontStyle?.includes('italic');
    if (style === 'underline') return selectedText.fontStyle?.includes('underline');
    if (style === 'strikethrough') return selectedText.fontStyle?.includes('line-through');
    
    return false;
  }, [selectedText]);

  return (
    <div className={`w-full space-y-3 ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
      {/* Quick Add Section */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Type text..."
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onQuickAdd();
            }}
            className={`min-h-[44px] flex-1 px-4 py-2.5 rounded-xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus-visible:border-arvdoul-purple text-sm transition-colors ${isDark ? 'bg-white/10 text-onmedia placeholder-white/40 border-white/10' : 'bg-arv-surface-inset text-arv-ink placeholder:text-arv-ink-muted border-arv-line'}`}
            aria-label="Quick text input"
          />
          <motion.button
            type="button"
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            onClick={onQuickAdd}
            disabled={!quickText.trim()}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-arvdoul-gradient text-onmedia text-sm font-bold flex items-center gap-2 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <Plus className="w-4 h-4" />
            Add
          </motion.button>
        </div>
        <p className={`text-xs text-center ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>or tap on the canvas to add text</p>
      </div>

      {/* Selected Text Editor */}
      {selectedText && (
        <>
          {/* Text Content */}
          <Section
            title="Text"
            icon={Type}
            expanded={expandedSections.text}
            onToggle={() => toggleSection('text')}
          >
            <input
              type="text"
              value={selectedText.text || ''}
              onChange={(e) => handleUpdate({ text: e.target.value })}
              className={`min-h-[44px] w-full px-4 py-3 rounded-xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus-visible:border-arvdoul-purple text-lg ${isDark ? 'bg-white/10 text-onmedia border-white/10' : 'bg-arv-surface-inset text-arv-ink border-arv-line'}`}
              aria-label="Edit text content"
              placeholder="Enter text..."
            />
          </Section>

          {/* Typography */}
          <Section
            title="Typography"
            icon={Type}
            expanded={expandedSections.style}
            onToggle={() => toggleSection('style')}
          >
            {/* Font Family */}
            <div className="space-y-2">
              <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Font Family</label>
              <FontSelector
                fontFamily={selectedText.fontFamily || 'Poppins'}
                onChange={(font) => handleUpdate({ fontFamily: font })}
              />
            </div>

            {/* Font Size */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Size</label>
                <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>{selectedText.fontSize || 48}px</span>
              </div>
              <div className="flex items-center gap-2">
                <input aria-label="Size"
                  type="range"
                  min={8}
                  max={300}
                  value={selectedText.fontSize || 48}
                  onChange={(e) => handleUpdate({ fontSize: Number(e.target.value) })}
                  className="flex-1 accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                />
              </div>
            </div>

            {/* Text Styles */}
            <div className="space-y-2">
              <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Style</label>
              <div className="flex items-center gap-2">
                <IconButton
                  icon={Bold}
                  isActive={isStyleActive('bold')}
                  onClick={() => toggleStyle('bold')}
                  label="Bold"
                />
                <IconButton
                  icon={Italic}
                  isActive={isStyleActive('italic')}
                  onClick={() => toggleStyle('italic')}
                  label="Italic"
                />
                <IconButton
                  icon={Underline}
                  isActive={isStyleActive('underline')}
                  onClick={() => toggleStyle('underline')}
                  label="Underline"
                />
                <IconButton
                  icon={Strikethrough}
                  isActive={isStyleActive('strikethrough')}
                  onClick={() => toggleStyle('strikethrough')}
                  label="Strikethrough"
                />
              </div>
            </div>

            {/* Alignment */}
            <div className="space-y-2">
              <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Alignment</label>
              <div className="flex items-center gap-2">
                <IconButton
                  icon={AlignLeft}
                  isActive={selectedText.textAlign === 'left'}
                  onClick={() => handleUpdate({ textAlign: 'left' }, true)}
                  label="Align left"
                />
                <IconButton
                  icon={AlignCenter}
                  isActive={selectedText.textAlign === 'center'}
                  onClick={() => handleUpdate({ textAlign: 'center' }, true)}
                  label="Align center"
                />
                <IconButton
                  icon={AlignRight}
                  isActive={selectedText.textAlign === 'right'}
                  onClick={() => handleUpdate({ textAlign: 'right' }, true)}
                  label="Align right"
                />
                <IconButton
                  icon={AlignJustify}
                  isActive={selectedText.textAlign === 'justify'}
                  onClick={() => handleUpdate({ textAlign: 'justify' }, true)}
                  label="Justify"
                />
              </div>
            </div>

            {/* Color */}
            <div className="space-y-2">
              <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Color</label>
              <div className="flex items-center gap-2 flex-wrap">
                <input aria-label="Color"
                  type="color"
                  value={selectedText.color || '#FFFFFF'}
                  onChange={(e) => handleUpdate({ color: e.target.value }, true)}
                  className="w-11 h-11 rounded-xl cursor-pointer"
                />
                {COLOR_PRESETS.slice(0, 8).map((color) => (
                  <button
                    type="button"
                    key={color}
                    onClick={() => handleUpdate({ color }, true)}
                    aria-pressed={selectedText.color === color}
                    className={`
                      min-w-[44px] min-h-[44px] rounded-xl transition-transform hover:scale-105 border border-black/15 dark:border-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                      ${selectedText.color === color ? `ring-2 ring-arvdoul-purple ring-offset-2 ${isDark ? 'ring-offset-gray-900' : 'ring-offset-white'}` : ''}
                    `}
                    style={{ backgroundColor: color }}
                    aria-label={`Set color to ${color}`}
                  />
                ))}
              </div>
            </div>

            {/* Opacity */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Opacity</label>
                <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>{selectedText.opacity ?? 100}%</span>
              </div>
              <input aria-label="Opacity"
                type="range"
                min={0}
                max={100}
                value={selectedText.opacity ?? 100}
                onChange={(e) => handleUpdate({ opacity: Number(e.target.value) })}
                className="w-full accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              />
            </div>

            {/* Letter Spacing */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Letter Spacing</label>
                <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>{selectedText.letterSpacing ?? 0}px</span>
              </div>
              <input aria-label="Letter Spacing"
                type="range"
                min={-10}
                max={20}
                value={selectedText.letterSpacing ?? 0}
                onChange={(e) => handleUpdate({ letterSpacing: Number(e.target.value) })}
                className="w-full accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              />
            </div>

            {/* Line Height */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Line Height</label>
                <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>{(selectedText.lineHeight ?? 1.2).toFixed(1)}</span>
              </div>
              <input aria-label="Line Height"
                type="range"
                min={0.5}
                max={3}
                step={0.1}
                value={selectedText.lineHeight ?? 1.2}
                onChange={(e) => handleUpdate({ lineHeight: Number(e.target.value) })}
                className="w-full accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              />
            </div>

            {/* Rotation */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Rotation</label>
                <span className={`text-xs tabular-nums ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>
                  {Math.round(((selectedText.rotation || 0) * 180 / Math.PI))}°
                </span>
              </div>
              <div className="flex items-center gap-2">
                <RotateCw className={`w-4 h-4 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-muted'}`} />
                <input aria-label="Rotation"
                  type="range"
                  min={-180}
                  max={180}
                  value={Math.round((selectedText.rotation || 0) * 180 / Math.PI)}
                  onChange={(e) =>
                    handleUpdate({ rotation: (Number(e.target.value) * Math.PI) / 180 })
                  }
                  className="flex-1 accent-arvdoul-purple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                />
              </div>
            </div>
          </Section>

          {/* Text Effects */}
          <Section
            title="Effects"
            icon={Sparkles}
            expanded={expandedSections.effects}
            onToggle={() => toggleSection('effects')}
            badge={selectedText.textEffect && selectedText.textEffect !== 'none' ? '1' : null}
          >
            {/* Shadow */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Shadow</label>
                <button
                  type="button"
                  onClick={() => handleUpdate({ shadowEnabled: !selectedText.shadowEnabled }, true)}
                  aria-pressed={!!selectedText.shadowEnabled}
                  className={`
                    min-h-[44px] min-w-[56px] px-3 py-1 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                    ${selectedText.shadowEnabled
                      ? isDark ? 'bg-arvdoul-purple/25 text-[var(--arv-brand-violet)] border border-arvdoul-purple/40' : 'bg-arvdoul-purple/10 text-arvdoul-purple border border-arvdoul-purple/30'
                      : isDark ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'bg-arv-surface-secondary text-arv-ink-secondary'
                    }
                  `}
                >
                  {selectedText.shadowEnabled ? 'On' : 'Off'}
                </button>
              </div>
              {selectedText.shadowEnabled && (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>X</label>
                      <input aria-label="Shadow X offset"
                        type="number"
                        value={selectedText.shadowX ?? 2}
                        onChange={(e) => handleUpdate({ shadowX: Number(e.target.value) })}
                        className={`min-h-[44px] w-full px-2.5 py-1.5 rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 text-onmedia' : 'bg-arv-surface-inset text-arv-ink border border-arv-line'}`}
                      />
                    </div>
                    <div>
                      <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>Y</label>
                      <input aria-label="Shadow Y offset"
                        type="number"
                        value={selectedText.shadowY ?? 2}
                        onChange={(e) => handleUpdate({ shadowY: Number(e.target.value) })}
                        className={`min-h-[44px] w-full px-2.5 py-1.5 rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 text-onmedia' : 'bg-arv-surface-inset text-arv-ink border border-arv-line'}`}
                      />
                    </div>
                    <div>
                      <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>Blur</label>
                      <input aria-label="Blur"
                        type="number"
                        value={selectedText.shadowBlur ?? 4}
                        onChange={(e) => handleUpdate({ shadowBlur: Number(e.target.value) })}
                        className={`min-h-[44px] w-full px-2.5 py-1.5 rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 text-onmedia' : 'bg-arv-surface-inset text-arv-ink border border-arv-line'}`}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>Shadow Color</label>
                    <input aria-label="Shadow Color"
                      type="color"
                      value={selectedText.shadowColor?.replace(/rgba?\([^)]+\)/, '#000000') || '#000000'}
                      onChange={(e) => handleUpdate({ shadowColor: e.target.value }, true)}
                      className="w-full min-h-[44px] rounded-lg cursor-pointer"
                    />
                  </div>
                </>
              )}
            </div>

            {/* Stroke */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className={`text-xs ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'text-arv-ink-secondary'} font-medium`}>Stroke</label>
                <button
                  type="button"
                  onClick={() => handleUpdate({ 
                    strokeWidth: selectedText.strokeWidth > 0 ? 0 : 2 
                  }, true)}
                  aria-pressed={selectedText.strokeWidth > 0}
                  className={`
                    min-h-[44px] min-w-[56px] px-3 py-1 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple
                    ${selectedText.strokeWidth > 0
                      ? isDark ? 'bg-arvdoul-purple/25 text-[var(--arv-brand-violet)] border border-arvdoul-purple/40' : 'bg-arvdoul-purple/10 text-arvdoul-purple border border-arvdoul-purple/30'
                      : isDark ? 'bg-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)]' : 'bg-arv-surface-secondary text-arv-ink-secondary'
                    }
                  `}
                >
                  {selectedText.strokeWidth > 0 ? 'On' : 'Off'}
                </button>
              </div>
              {selectedText.strokeWidth > 0 && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>Width</label>
                    <input aria-label="Width"
                      type="number"
                      min={1}
                      max={20}
                      value={selectedText.strokeWidth ?? 2}
                      onChange={(e) => handleUpdate({ strokeWidth: Number(e.target.value) })}
                      className={`min-h-[44px] w-full px-2.5 py-1.5 rounded-lg text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${isDark ? 'bg-white/10 text-onmedia' : 'bg-arv-surface-inset text-arv-ink border border-arv-line'}`}
                    />
                  </div>
                  <div>
                    <label className={`text-[10px] ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_40%,transparent)]' : 'text-arv-ink-secondary'}`}>Color</label>
                    <input aria-label="Color"
                      type="color"
                      value={selectedText.strokeColor || '#000000'}
                      onChange={(e) => handleUpdate({ strokeColor: e.target.value }, true)}
                      className="w-full min-h-[44px] rounded-lg cursor-pointer"
                    />
                  </div>
                </div>
              )}
            </div>
          </Section>

          {/* Delete Button */}
          <motion.button
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => handleDeleteText?.(selectedText.id)}
            className="min-h-[44px] w-full flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] transition-colors font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <Trash2 className="w-4 h-4" />
            Delete Text
          </motion.button>
        </>
      )}

      {/* No Selection State */}
      {!selectedText && (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <Type className={`w-12 h-12 mb-3 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_20%,transparent)]' : 'text-arv-ink-muted'}`} />
          <p className={`text-sm ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_50%,transparent)]' : 'text-arv-ink-secondary'}`}>No text selected</p>
          <p className={`text-xs mt-1 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_30%,transparent)]' : 'text-arv-ink-muted'}`}>Add text or select existing text to edit</p>
        </div>
      )}
    </div>
  );
});

TextTool.displayName = 'TextTool';

TextTool.propTypes = {
  /** Currently selected text layer */
  selectedText: PropTypes.object,
  /** Function to update selected text properties */
  updateSelectedText: PropTypes.func,
  /** Function to delete text layer */
  handleDeleteText: PropTypes.func,
  /** Function to add new text */
  handleQuickAddText: PropTypes.func,
};

export default TextTool;