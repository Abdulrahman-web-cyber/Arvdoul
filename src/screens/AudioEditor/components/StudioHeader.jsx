// src/screens/AudioEditor/components/StudioHeader.jsx

import { useState, useEffect, useRef } from "react";
import {
  X, Undo2, Redo2, Download, ChevronDown, Check, Send, Pencil
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { cn } from '../../../lib/utils';
import ArvdoulLogo from '../../../components/Shared/ArvdoulLogo';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';

export default function StudioHeader({
  projectName = 'Untitled Audio Session',
  setProjectName,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  onExport,
  isExporting = false,
  hasSource = false,
  isDark = true,
}) {
  const navigate = useNavigate();
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [draftName, setDraftName] = useState(projectName);
  const exportMenuRef = useRef(null);

  useEffect(() => {
    if (!isRenaming) setDraftName(projectName);
  }, [projectName, isRenaming]);

  useEffect(() => {
    if (!showExportMenu) return undefined;
    const handlePointerDown = (e) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target)) {
        setShowExportMenu(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showExportMenu]);

  const commitRename = () => {
    const next = draftName.trim();
    if (next && next !== projectName) setProjectName?.(next);
    else setDraftName(projectName);
    setIsRenaming(false);
  };

  // Export is performed by the parent (a real MediaRecorder render). The header
  // only reports progress; it never claims success on a timer.
  const handleExportOption = (format) => {
    setShowExportMenu(false);
    onExport?.(format);
  };

  return (
    <header className={cn(
      "sticky top-0 z-30 px-3 sm:px-4 py-2 border-b flex items-center justify-between gap-2 backdrop-blur transition-colors",
      isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-white/10 text-onmedia" : "bg-white/95 border-arv-line text-arv-ink shadow-sm"
    )}>
      {/* Left: Close, Logo & Project Name */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/create-post'))}
          aria-label="Exit studio"
          className={cn(
            "min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center border transition cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark ? "bg-white/5 border-white/10 hover:bg-white/10 text-arv-ink-muted" : "bg-arv-surface-inset border-arv-line hover:bg-[var(--arv-surface-pressed)] text-arv-ink"
          )}
          title="Exit Studio"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="hidden xs:block shrink-0">
          <ArvdoulLogo size={28} showWordmark={false} />
        </div>

        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-[var(--arv-brand-violet)]">ARVDOUL</span>
            <span className="text-[11px] font-bold opacity-65">Audio Studio</span>
          </div>
          {isRenaming ? (
            <input
              autoFocus
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') { setDraftName(projectName); setIsRenaming(false); }
              }}
              className={cn(
                'text-sm font-bold bg-transparent border-b outline-none w-[150px] sm:w-64 py-1 focus-visible:ring-2 focus-visible:ring-arvdoul-purple rounded-sm',
                isDark ? 'border-white/30 text-onmedia' : 'border-arv-line text-arv-ink'
              )}
              aria-label="Session name"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsRenaming(true)}
              className="min-h-[36px] text-left flex items-center gap-1.5 text-sm font-bold hover:opacity-80 cursor-pointer rounded-lg px-1 -ml-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              title="Rename session"
            >
              <span className="truncate max-w-[135px] sm:max-w-xs">{projectName}</span>
              <Pencil className="w-3 h-3 opacity-60 shrink-0" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Center: Undo, Redo */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo"
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl disabled:opacity-30 cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="Redo"
          className={cn(
            "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl disabled:opacity-30 cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark ? "text-arv-ink-muted hover:text-onmedia hover:bg-white/5" : "text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]"
          )}
          title="Redo (Ctrl+Y)"
        >
          <Redo2 className="w-4 h-4" />
        </button>
      </div>

      {/* Right: local session status & Export Button */}
      <div className="flex items-center gap-2 relative">
        <div className="hidden md:flex items-center gap-1 text-[11px] font-medium text-[var(--arv-success)] px-2.5 py-1 rounded-full bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]">
          <Check className="w-3 h-3" aria-hidden="true" />
          <span>This session</span>
        </div>

        <div className="relative" ref={exportMenuRef}>
          <button
            type="button"
            onClick={() => setShowExportMenu((prev) => !prev)}
            disabled={isExporting || !hasSource}
            aria-expanded={showExportMenu}
            aria-haspopup="menu"
            title={hasSource ? 'Export mix' : 'Load audio into the session first'}
            className="min-h-[44px] px-3.5 sm:px-4 rounded-xl font-bold text-xs text-onmedia shadow-lg flex items-center gap-1.5 hover:brightness-105 active:scale-95 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:brightness-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isExporting ? 'Exporting…' : 'Export'}</span>
            <ChevronDown className={cn("w-3.5 h-3.5 opacity-80 transition-transform", showExportMenu && "rotate-180")} aria-hidden="true" />
          </button>

          {/* Export Dropdown Menu */}
          {showExportMenu && (
            <div
              role="menu"
              aria-label="Export options"
              className={cn(
                "absolute right-0 mt-2 w-56 rounded-xl border p-1.5 shadow-2xl z-50 backdrop-blur",
                isDark ? "bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/15 text-onmedia" : "bg-white border-arv-line text-arv-ink"
              )}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => handleExportOption('WAV')}
                className="w-full min-h-[44px] text-left px-3 py-2 rounded-lg text-xs font-semibold hover:bg-arvdoul-purple/15 flex items-center justify-between cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <span>Master WAV (16-bit PCM)</span>
                <span className={cn("text-[10px]", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>Lossless</span>
              </button>
              <div className={cn("my-1 border-t", isDark ? "border-white/10" : "border-arv-line")} />
              <button
                type="button"
                role="menuitem"
                onClick={() => handleExportOption('Post')}
                className="w-full min-h-[44px] text-left px-3 py-2 rounded-lg text-xs font-bold text-[var(--arv-brand-violet)] hover:bg-arvdoul-purple/15 flex items-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Send to Create Post</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
