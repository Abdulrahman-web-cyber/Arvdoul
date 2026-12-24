import { logIgnored } from '../../../utils/logIgnored.js';
// src/screens/VideoEditor/components/ToolPanels.jsx

import { useState, useEffect, useRef } from "react";
import PropTypes from 'prop-types';
import { Palette, Sliders, Type, Music, Smile, Layers, Sparkles, Wand2, Plus, Check, Play, Pause, RefreshCw, Zap, Scissors, Bot, Gauge, Shield, Grid, PenTool } from "lucide-react";
import { FILTERS_LIST, TRANSITIONS_LIST, EFFECTS_LIST, FONT_LIST, STICKER_CATEGORIES, STOCK_AUDIO, RESOLUTION_PRESETS } from "../constants";
import { useTheme } from '../../../context/ThemeContext';

export default function ToolPanels({
  activeTool,
  filterId = 'none',
  onSelectFilter,
  adjustments = {
    brightness: 100,
    contrast: 100,
    saturate: 100,
    blur: 0,
    sepia: 0,
    hueRotate: 0,
    opacity: 100
  },
  onUpdateAdjustment,
  onResetAdjustments,
  transitionId = 'none',
  onSelectTransition,
  activeEffect = 'none',
  onSelectEffect,
  stabilizeMode = 'off',
  onSelectStabilizeMode,
  onAddTextClip,
  onAddStickerClip,
  onAddAudioClip,
  onApplyAITool,
  isProcessingAI = false,
  aiStatusMessage = '',
  playbackSpeed = 1.0,
  onSpeedChange,
  isReverse = false,
  onToggleReverse,
  selectedResolution,
  onSelectResolution,
}) {
  const { isDark } = useTheme();

  // Local state for text adder
  const [newText, setNewText] = useState('New Title');
  const [selectedFont, setSelectedFont] = useState('Plus Jakarta Sans');
  const [textColor, setTextColor] = useState('#ffffff');
  const [textBgColor, setTextBgColor] = useState('rgba(16,185,129,0.25)');
  const [textFontSize, setTextFontSize] = useState(32);

  // Sticker subcategory
  const [stickerCategory, setStickerCategory] = useState('emojis');

  // Audio preview playback
  const [previewingAudioId, setPreviewingAudioId] = useState(null);
  const audioElRef = useRef(null);

  useEffect(() => {
    return () => {
      if (audioElRef.current) {
        audioElRef.current.pause();
        audioElRef.current = null;
      }
    };
  }, []);

  const togglePreviewAudio = (audio) => {
    if (previewingAudioId === audio.id) {
      audioElRef.current?.pause();
      setPreviewingAudioId(null);
    } else {
      audioElRef.current?.pause();
      const newAudio = new Audio(audio.url);
      newAudio.play().catch(logIgnored('src/screens/VideoEditor/components/ToolPanels.jsx:76'));
      newAudio.onended = () => setPreviewingAudioId(null);
      audioElRef.current = newAudio;
      setPreviewingAudioId(audio.id);
    }
  };

  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';
  const containerClass = isDark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_90%,transparent)] border-white/10 text-arv-ink-muted'
    : 'bg-white/95 border-arv-line text-arv-ink';
  const headingClass = isDark ? 'text-onmedia' : 'text-arv-ink';
  const mutedBtnClass = isDark
    ? 'text-arv-ink-muted hover:text-onmedia bg-white/5 hover:bg-white/10'
    : 'text-arv-ink-secondary hover:text-arv-ink bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)]';
  const cardInactiveClass = isDark
    ? 'bg-white/5 hover:bg-white/10 border-white/5 text-arv-ink-muted'
    : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] border-arv-line text-arv-ink';

  // Render sub-panel depending on active ribbon tool
  switch (activeTool) {
    case 'filters':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>
                Cinematic Color Presets & LUTs
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSelectFilter?.('none')}
              className={`min-h-[44px] text-[11px] px-3 py-1 rounded-lg transition-colors ${focusRing} ${mutedBtnClass}`}
            >
              Reset Filter
            </button>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-2 max-h-36 overflow-y-auto pr-1">
            {FILTERS_LIST.map((filter) => {
              const isSelected = filterId === filter.id;
              return (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectFilter?.(filter.id)}
                  className={`group flex flex-col items-center p-1.5 rounded-xl transition-all border ${focusRing} ${
                    isSelected
                      ? 'bg-arvdoul-purple/20 border-arvdoul-purple ring-2 ring-arvdoul-purple/50 scale-105'
                      : cardInactiveClass
                  }`}
                >
                  <div className={`w-full h-10 rounded-lg ${filter.thumbnail} shadow-inner flex items-center justify-center relative overflow-hidden`}>
                    {isSelected && (
                      <div className="w-5 h-5 rounded-full bg-black/60 flex items-center justify-center text-[var(--arv-brand-violet)]">
                        <Check className="w-3.5 h-3.5" />
                      </div>
                    )}
                  </div>
                  <span className={`text-[11px] font-medium truncate mt-1 w-full text-center ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                    {filter.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      );

    case 'adjust':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-[var(--arv-info)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>
                Precision Color Adjustments
              </span>
            </div>
            <button
              type="button"
              onClick={onResetAdjustments}
              className={`min-h-[44px] flex items-center gap-1 text-[11px] px-3 py-1 rounded-lg transition-colors ${focusRing} ${mutedBtnClass}`}
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reset All</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { id: 'brightness', label: 'Brightness', min: 20, max: 200, unit: '%' },
              { id: 'contrast', label: 'Contrast', min: 20, max: 200, unit: '%' },
              { id: 'saturate', label: 'Saturation', min: 0, max: 250, unit: '%' },
              { id: 'blur', label: 'Blur Softness', min: 0, max: 20, unit: 'px' },
              { id: 'sepia', label: 'Sepia Warmth', min: 0, max: 100, unit: '%' },
              { id: 'hueRotate', label: 'Hue Rotate', min: 0, max: 360, unit: '°' },
            ].map((param) => (
              <div key={param.id} className={`p-2 rounded-xl border ${isDark ? 'bg-black/30 border-white/5' : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_80%,transparent)] border-arv-line'}`}>
                <div className={`flex items-center justify-between text-xs mb-1 ${isDark ? 'text-arv-ink-muted' : 'text-arv-ink'}`}>
                  <span className="font-semibold">{param.label}</span>
                  <span className="font-mono tabular-nums text-[var(--arv-brand-violet)] font-bold">
                    {adjustments[param.id] ?? 100}{param.unit}
                  </span>
                </div>
                <input
                  aria-label={`${param.label} adjustment`}
                  type="range"
                  min={param.min}
                  max={param.max}
                  value={adjustments[param.id] ?? 100}
                  onChange={(e) => onUpdateAdjustment?.(param.id, parseFloat(e.target.value))}
                  className={`w-full h-2 rounded-lg appearance-none cursor-pointer accent-arvdoul-purple ${focusRing} ${isDark ? 'bg-white/20' : 'bg-arv-surface-secondary'}`}
                />
              </div>
            ))}
          </div>
        </div>
      );

    case 'transition':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center gap-2 mb-2">
            <Layers className="w-4 h-4 text-[var(--arv-brand-violet)]" />
            <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Clip Transitions</span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-12 gap-2">
            {TRANSITIONS_LIST.map((t) => {
              const isSelected = transitionId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectTransition?.(t.id)}
                  className={`min-h-[54px] flex flex-col items-center justify-center p-2 rounded-xl text-xs transition-all border ${focusRing} ${
                    isSelected
                      ? 'bg-arvdoul-purple/20 border-arvdoul-purple text-[var(--arv-brand-violet)] ring-1 ring-arvdoul-purple'
                      : cardInactiveClass
                  }`}
                >
                  <Sparkles className="w-4 h-4 mb-1 text-[var(--arv-brand-violet)]" />
                  <span className="text-[11px] truncate">{t.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      );

    case 'text':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Type className="w-4 h-4 text-[var(--arv-success)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Typography & Titles</span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (newText.trim()) {
                  onAddTextClip?.({
                    text: newText,
                    fontFamily: selectedFont,
                    color: textColor,
                    bgColor: textBgColor,
                    fontSize: textFontSize,
                  });
                }
              }}
              className={`min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-[var(--arv-success)] to-[var(--arv-success)] text-onmedia rounded-xl text-xs font-semibold shadow-md active:scale-95 transition-all ${focusRing}`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add to Timeline</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-center">
            <div className="md:col-span-2">
              <input
                aria-label="Caption or title text"
                type="text"
                value={newText}
                onChange={(e) => setNewText(e.target.value)}
                placeholder="Enter caption or title..."
                className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-xs ${focusRing} ${
                  isDark ? 'bg-black/40 border-white/15 text-onmedia' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
                }`}
              />
            </div>

            <div>
              <select
                aria-label="Font"
                value={selectedFont}
                onChange={(e) => setSelectedFont(e.target.value)}
                className={`w-full min-h-[44px] px-3 py-2 rounded-xl border text-xs ${focusRing} ${
                  isDark ? 'bg-black/40 border-white/15 text-onmedia' : 'bg-arv-surface-inset border-arv-line text-arv-ink'
                }`}
              >
                {FONT_LIST.map((f) => (
                  <option key={f.id} value={f.id} className={isDark ? 'bg-arv-surface-raised text-onmedia' : 'bg-white text-arv-ink'}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-arv-ink-muted">Color</span>
                <input
                  type="color"
                  value={textColor}
                  onChange={(e) => setTextColor(e.target.value)}
                  aria-label="Text color"
                  className={`w-10 h-10 rounded-lg border-0 cursor-pointer bg-transparent ${focusRing}`}
                />
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-arv-ink-muted">BG</span>
                <input
                  type="color"
                  value={textBgColor?.startsWith('#') ? textBgColor : '#10b981'}
                  onChange={(e) => setTextBgColor(e.target.value)}
                  aria-label="Text background color"
                  className={`w-10 h-10 rounded-lg border-0 cursor-pointer bg-transparent ${focusRing}`}
                />
              </div>
              <div className="flex-1 flex items-center gap-1">
                <span className="text-[10px] text-arv-ink-muted">Size</span>
                <input
                  aria-label="Text font size"
                  type="range"
                  min="16"
                  max="64"
                  value={textFontSize}
                  onChange={(e) => setTextFontSize(parseInt(e.target.value, 10))}
                  className={`w-full h-2 rounded accent-[var(--arv-success)] ${focusRing} ${isDark ? 'bg-white/20' : 'bg-arv-surface-secondary'}`}
                />
              </div>
            </div>
          </div>
        </div>
      );

    case 'stickers':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Smile className="w-4 h-4 text-[var(--arv-warning)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Stickers & Graphics</span>
            </div>

            {/* Category tabs */}
            <div className={`flex items-center gap-1 p-0.5 rounded-xl border ${isDark ? 'bg-black/40 border-white/10' : 'bg-arv-surface-inset border-arv-line'}`}>
              {STICKER_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={stickerCategory === cat.id}
                  onClick={() => setStickerCategory(cat.id)}
                  className={`min-h-[44px] px-3 py-1 rounded-lg text-xs font-semibold transition-all ${focusRing} ${
                    stickerCategory === cat.id
                      ? 'bg-arvdoul-indigo text-onmedia'
                      : isDark
                        ? 'text-arv-ink-muted hover:text-onmedia'
                        : 'text-arv-ink-secondary hover:text-arv-ink'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto py-1">
            {STICKER_CATEGORIES.find((c) => c.id === stickerCategory)?.items.map((item, idx) => (
              <button
                key={idx}
                type="button"
                aria-label={`Add sticker ${item}`}
                onClick={() => onAddStickerClip?.(item)}
                className={`min-w-[48px] min-h-[48px] w-12 h-12 rounded-2xl border hover:border-arvdoul-purple flex items-center justify-center text-2xl transition-all active:scale-95 shrink-0 ${focusRing} ${
                  isDark ? 'bg-white/5 hover:bg-arvdoul-purple/20 border-white/10' : 'bg-arv-surface-inset hover:bg-arvdoul-purple/10 border-arv-line'
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      );

    case 'audio':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Music className="w-4 h-4 text-[var(--arv-success)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Royalty-Free Music Library</span>
            </div>
          </div>

          {STOCK_AUDIO.length === 0 && (
            <div className="flex flex-col items-center justify-center text-center py-6">
              <Music className="w-8 h-8 text-arv-ink-secondary mb-2" />
              <p className={`text-xs font-semibold mb-1 ${headingClass}`}>No royalty-free tracks yet</p>
              <p className="text-[11px] text-arv-ink-muted">
                The licensed music catalog will appear here once a provider is connected. Record a voiceover or add your own audio instead.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
            {STOCK_AUDIO.map((audio) => {
              const isPreviewPlaying = previewingAudioId === audio.id;
              return (
                <div
                  key={audio.id}
                  className={`flex items-center justify-between p-2.5 rounded-xl border transition-colors ${
                    isDark ? 'bg-black/40 border-white/10 hover:border-white/20' : 'bg-arv-surface-inset border-arv-line hover:border-arv-line'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => togglePreviewAudio(audio)}
                      aria-label={isPreviewPlaying ? `Pause ${audio.title}` : `Play ${audio.title}`}
                      className={`min-w-[44px] min-h-[44px] rounded-full bg-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] text-[var(--arv-success)] hover:bg-[var(--arv-success)] hover:text-onmedia flex items-center justify-center transition-all shrink-0 ${focusRing}`}
                    >
                      {isPreviewPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
                    </button>
                    <div className="min-w-0">
                      <div className={`text-xs font-semibold truncate ${headingClass}`}>{audio.title}</div>
                      <div className="text-[10px] text-arv-ink-muted tabular-nums">{audio.genre} • {audio.duration}</div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onAddAudioClip?.(audio)}
                    aria-label={`Add ${audio.title} to timeline`}
                    className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg transition-colors ml-2 shrink-0 ${focusRing} ${
                      isDark ? 'bg-white/10 hover:bg-[var(--arv-success)] text-onmedia' : 'bg-white hover:bg-[var(--arv-success)] hover:text-onmedia text-arv-ink'
                    }`}
                    title="Add track to timeline"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      );

    case 'effects':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Visual FX & Shaders</span>
            </div>
            <button
              type="button"
              onClick={() => onSelectEffect?.('none')}
              className={`min-h-[44px] text-[11px] px-3 py-1 rounded-lg ${focusRing} ${mutedBtnClass}`}
            >
              Clear Effects
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
            {EFFECTS_LIST.map((fx) => {
              const isSelected = activeEffect === fx.id;
              return (
                <button
                  key={fx.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectEffect?.(fx.id)}
                  className={`min-h-[54px] flex flex-col justify-center p-2.5 rounded-xl text-left transition-all border ${focusRing} ${
                    isSelected
                      ? 'bg-arvdoul-purple/20 border-arvdoul-purple ring-1 ring-arvdoul-purple'
                      : cardInactiveClass
                  }`}
                >
                  <span className={`text-xs font-semibold ${headingClass}`}>{fx.name}</span>
                  <span className="text-[10px] text-arv-ink-muted truncate mt-0.5">{fx.desc}</span>
                </button>
              );
            })}
          </div>
        </div>
      );

    case 'ai':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Wand2 className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Studio Smart Tools</span>
            </div>
            {isProcessingAI && (
              <span role="status" className="text-xs text-[var(--arv-brand-violet)] flex items-center gap-1.5 font-medium">
                <Bot className="w-3.5 h-3.5" />
                <span>{aiStatusMessage || 'Processing...'}</span>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2">
            {[
              { id: 'captions', title: 'Auto Subtitles & Captions', desc: 'Generate synchronized speech-to-text', icon: Type },
              { id: 'smart_cut', title: 'Smart Silence Trimmer', desc: 'Remove pauses and dead air automatically', icon: Scissors },
              { id: 'enhance', title: 'Auto Color & Tone Grade', desc: 'Calibrated brightness, contrast & color punch', icon: Zap },
              { id: 'bg_remove', title: 'Subject Cutout Pipeline', desc: 'Rotoscoping cutout workflow', icon: Wand2 },
            ].map((tool) => {
              const Icon = tool.icon;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => onApplyAITool?.(tool.id)}
                  disabled={isProcessingAI}
                  className={`min-h-[60px] flex items-start gap-2.5 p-3 rounded-2xl border hover:border-arvdoul-purple/50 text-left transition-all group disabled:opacity-50 ${focusRing} ${
                    isDark
                      ? 'bg-gradient-to-br from-white/5 to-white/[0.02] hover:from-arvdoul-purple/20 hover:to-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] border-white/10'
                      : 'bg-[color-mix(in_srgb,var(--arv-surface-inset)_70%,transparent)] hover:bg-arvdoul-purple/10 border-arv-line'
                  }`}
                >
                  <div className="w-8 h-8 rounded-xl bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <div className={`text-xs font-semibold ${headingClass}`}>{tool.title}</div>
                    <div className="text-[10px] text-arv-ink-muted leading-tight mt-0.5">{tool.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      );

    case 'speed':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Playback Speed & Curve</span>
            </div>
            <span className="text-xs font-mono tabular-nums font-bold text-[var(--arv-brand-violet)] bg-arvdoul-purple/10 px-2.5 py-0.5 rounded-full border border-arvdoul-purple/20">
              {playbackSpeed}x
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap mb-3">
            {[0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 4.0].map((spd) => (
              <button
                key={spd}
                type="button"
                aria-pressed={playbackSpeed === spd}
                onClick={() => onSpeedChange?.(spd)}
                className={`min-h-[44px] min-w-[48px] px-3 py-2 rounded-xl text-xs font-semibold tabular-nums transition-all ${focusRing} ${
                  playbackSpeed === spd
                    ? 'bg-arvdoul-gradient text-onmedia shadow-xs scale-105'
                    : cardInactiveClass
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>
          <div className={`flex items-center gap-4 pt-2 border-t ${isDark ? 'border-white/10' : 'border-arv-line'}`}>
            <button
              type="button"
              aria-pressed={isReverse}
              onClick={() => onToggleReverse?.()}
              className={`min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium border transition-all ${focusRing} ${
                isReverse
                  ? 'bg-arvdoul-indigo text-onmedia border-arvdoul-purple shadow-md'
                  : cardInactiveClass
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isReverse ? 'rotate-180' : ''}`} />
              <span>Reverse Video</span>
            </button>
            <span className="text-[11px] text-arv-ink-muted">
              Adjusts clip playback pace across timeline and export
            </span>
          </div>
        </div>
      );

    case 'stabilize':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Framing Overscan & Stabilization</span>
            </div>
            <button
              type="button"
              aria-pressed={stabilizeMode !== 'off'}
              onClick={() => onSelectStabilizeMode?.(stabilizeMode === 'off' ? 'standard' : 'off')}
              className={`min-h-[44px] text-[11px] font-semibold px-3 py-1 rounded-full border transition-colors ${focusRing} ${
                stabilizeMode !== 'off'
                  ? 'text-[var(--arv-success)] bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]'
                  : isDark
                    ? 'text-arv-ink-muted bg-white/5 border-white/10'
                    : 'text-arv-ink-secondary bg-arv-surface-inset border-arv-line'
              }`}
            >
              {stabilizeMode !== 'off' ? 'Active' : 'Off'}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {[
              { id: 'standard', name: 'Standard Smooth (4% crop)', desc: 'Subtle edge crop to steady framing jitter' },
              { id: 'cinematic', name: 'Cinematic SteadyCam (8% crop)', desc: 'Deeper overscan crop for tracking pans' },
              { id: 'action', name: 'Action Horizon Lock (12% crop)', desc: 'Maximum overscan margin for fast motion' },
            ].map((st) => {
              const isSelected = stabilizeMode === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onSelectStabilizeMode?.(isSelected ? 'off' : st.id)}
                  className={`min-h-[56px] p-2.5 rounded-xl border text-left transition-all ${focusRing} ${
                    isSelected
                      ? 'bg-arvdoul-purple/20 border-arvdoul-purple ring-1 ring-arvdoul-purple'
                      : cardInactiveClass
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-bold ${headingClass}`}>{st.name}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />}
                  </div>
                  <p className="text-[10px] text-arv-ink-muted mt-1">{st.desc}</p>
                </button>
              );
            })}
          </div>
        </div>
      );

    case 'draw':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <PenTool className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Draw & Annotate Video Frame</span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {['#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#ffffff'].map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Mark in ${c}`}
                onClick={() => onAddTextClip?.({ text: '✏️ Annotation', color: c, fontSize: 24, fontFamily: 'Plus Jakarta Sans', bgColor: 'transparent' })}
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-white/10 transition-transform ${focusRing}`}
                title={`Mark in ${c}`}
              >
                <span className="w-7 h-7 rounded-full ring-2 ring-white/20 shadow-md block" style={{ backgroundColor: c }} />
              </button>
            ))}
            <span className="text-xs text-arv-ink-muted">Click a color to drop an annotation layer on the playhead</span>
          </div>
        </div>
      );

    case 'more':
      return (
        <div className={`w-full rounded-2xl sm:rounded-3xl p-3 sm:p-4 border backdrop-blur shadow-2xl ${containerClass}`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Grid className="w-4 h-4 text-[var(--arv-brand-violet)]" />
              <span className={`text-xs sm:text-sm font-bold ${headingClass}`}>Format, Aspect Ratio & Canvas</span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {RESOLUTION_PRESETS.map((res) => (
              <button
                key={res.id}
                type="button"
                aria-pressed={selectedResolution?.id === res.id}
                onClick={() => onSelectResolution?.(res)}
                className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all border ${focusRing} ${
                  selectedResolution?.id === res.id
                    ? 'bg-arvdoul-gradient text-onmedia border-white/25 ring-1 ring-white/25 shadow-sm'
                    : cardInactiveClass
                }`}
              >
                <span>{res.aspect}</span>
                <span className="text-[10px] opacity-75">({res.label})</span>
              </button>
            ))}
          </div>
        </div>
      );

    default:
      return null;
  }
}

ToolPanels.propTypes = {
  activeTool: PropTypes.string,
  filterId: PropTypes.string,
  onSelectFilter: PropTypes.func,
  adjustments: PropTypes.object,
  onUpdateAdjustment: PropTypes.func,
  onResetAdjustments: PropTypes.func,
  transitionId: PropTypes.string,
  onSelectTransition: PropTypes.func,
  activeEffect: PropTypes.string,
  onSelectEffect: PropTypes.func,
  stabilizeMode: PropTypes.string,
  onSelectStabilizeMode: PropTypes.func,
  onAddTextClip: PropTypes.func,
  onAddStickerClip: PropTypes.func,
  onAddAudioClip: PropTypes.func,
  onApplyAITool: PropTypes.func,
  isProcessingAI: PropTypes.bool,
  aiStatusMessage: PropTypes.string,
  playbackSpeed: PropTypes.number,
  onSpeedChange: PropTypes.func,
  isReverse: PropTypes.bool,
  onToggleReverse: PropTypes.func,
  selectedResolution: PropTypes.object,
  onSelectResolution: PropTypes.func,
};
