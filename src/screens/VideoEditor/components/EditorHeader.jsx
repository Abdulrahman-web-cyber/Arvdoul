// src/screens/VideoEditor/components/EditorHeader.jsx

import { useState, useRef, useEffect } from "react";
import PropTypes from 'prop-types';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X, Undo2, Redo2, Crop, Upload, ChevronDown, Check,
  Moon, Sun, Sparkles, FolderOpen, Plus, Save
} from 'lucide-react';
import { RESOLUTION_PRESETS } from '../constants';
import { useTheme } from '../../../context/ThemeContext';

// Relative save label derived from a real stored timestamp. A missing or
// unparseable timestamp is unknown ("—"), never a fabricated "Just now".
function formatSavedAt(iso) {
  if (!iso) return '—';
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '—';
  const mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function EditorHeader({
  projectName,
  onProjectNameChange,
  onClose,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  currentResolution,
  onSelectResolution,
  onExportClick,
  onSaveProject,
  onNewProject,
  savedProjects = [],
  onLoadProject,
}) {
  const { isDark, toggleTheme } = useTheme();

  const [showProjectsMenu, setShowProjectsMenu] = useState(false);
  const [showAspectMenu, setShowAspectMenu] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [tempTitle, setTempTitle] = useState(projectName || 'Video Studio');

  const menuRef = useRef(null);
  const aspectRef = useRef(null);

  useEffect(() => {
    setTempTitle(projectName || 'Video Studio');
  }, [projectName]);

  // Click outside & Escape key to close menus
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setShowProjectsMenu(false);
      }
      if (aspectRef.current && !aspectRef.current.contains(e.target)) {
        setShowAspectMenu(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowProjectsMenu(false);
        setShowAspectMenu(false);
        setIsEditingTitle(false);
      }
    };
    document.addEventListener('pointerdown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleTitleSubmit = () => {
    setIsEditingTitle(false);
    if (tempTitle.trim() && onProjectNameChange) {
      onProjectNameChange(tempTitle.trim());
    }
  };

  const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple';
  const iconBtnClass = isDark
    ? 'bg-white/10 hover:bg-white/20 text-arv-ink-muted'
    : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink';
  const menuPanelClass = isDark
    ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/15 text-arv-ink-muted'
    : 'bg-white/95 border-arv-line text-arv-ink';
  const menuItemHover = isDark ? 'hover:bg-white/10 text-arv-ink-muted' : 'hover:bg-[var(--arv-surface-hover)] text-arv-ink';

  return (
    <header
      className={`relative z-30 flex items-center justify-between px-3 md:px-6 py-2 backdrop-blur border-b ${
        isDark ? 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-white/10' : 'bg-[color-mix(in_srgb,var(--arv-canvas)_95%,transparent)] border-arv-line'
      }`}
    >
      {/* Left: Close Button */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        <button
          id="editor-close-btn"
          type="button"
          onClick={onClose}
          aria-label="Close Video Studio"
          className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all duration-200 active:scale-95 shadow-sm ${focusRing} ${iconBtnClass}`}
        >
          <X className="w-5 h-5" />
        </button>

        {/* Theme Toggle */}
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? 'Switch to Light Studio' : 'Switch to Dark Studio'}
          className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all text-xs ${focusRing} ${
            isDark ? 'bg-white/5 hover:bg-white/15 text-arv-ink-muted' : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink'
          }`}
          title={isDark ? 'Switch to Light Studio' : 'Switch to Dark Studio'}
        >
          {isDark ? <Sun className="w-4 h-4 text-[var(--arv-warning)]" /> : <Moon className="w-4 h-4 text-[var(--arv-info)]" />}
        </button>
      </div>

      {/* Center: Brand & Project Dropdown */}
      <div className="relative flex flex-col items-center justify-center min-w-0 px-2" ref={menuRef}>
        <button
          type="button"
          aria-label="Project menu"
          aria-expanded={showProjectsMenu}
          aria-haspopup="menu"
          className={`flex items-center gap-1.5 cursor-pointer select-none group rounded-lg px-2 py-0.5 ${focusRing}`}
          onClick={() => setShowProjectsMenu((prev) => !prev)}
        >
          <span className="text-sm sm:text-base font-black tracking-widest bg-arvdoul-gradient bg-clip-text text-transparent">
            ARVDOUL
          </span>
          <Sparkles className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-1">
          {isEditingTitle ? (
            <input
              aria-label="Project title"
              type="text"
              value={tempTitle}
              autoFocus
              onChange={(e) => setTempTitle(e.target.value)}
              onBlur={handleTitleSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleTitleSubmit();
                if (e.key === 'Escape') setIsEditingTitle(false);
              }}
              className={`text-xs font-semibold px-2.5 py-1 rounded-lg border border-arvdoul-purple text-center max-w-[160px] ${focusRing} ${
                isDark ? 'bg-white/10 text-onmedia' : 'bg-white text-arv-ink'
              }`}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowProjectsMenu((prev) => !prev)}
              className={`flex items-center gap-1 min-h-[28px] px-2 rounded-md text-xs transition-colors font-medium truncate max-w-[160px] sm:max-w-[220px] ${focusRing} ${
                isDark ? 'text-arv-ink-muted hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
              }`}
            >
              <span className="truncate">{projectName || 'Video Studio'}</span>
              <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${showProjectsMenu ? 'rotate-180 text-[var(--arv-brand-violet)]' : ''}`} />
            </button>
          )}
        </div>

        {/* Project Selector Menu */}
        <AnimatePresence>
          {showProjectsMenu && (
            <motion.div
              role="menu"
              aria-label="Studio project options"
              initial={{ opacity: 0, y: 8, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              className={`absolute top-full mt-2 w-64 rounded-2xl backdrop-blur border shadow-2xl p-2 z-50 ${menuPanelClass}`}
            >
              <div className="px-3 py-1.5 text-[11px] font-semibold text-arv-ink-muted uppercase tracking-wider">
                Studio Project
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setIsEditingTitle(true);
                  setShowProjectsMenu(false);
                }}
                className={`w-full min-h-[44px] flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-colors text-left ${focusRing} ${menuItemHover}`}
              >
                <span>Rename Project</span>
                <span className="text-[10px] text-arv-ink-muted">Edit</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onSaveProject?.();
                  setShowProjectsMenu(false);
                }}
                className={`w-full min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs transition-colors ${focusRing} ${menuItemHover}`}
              >
                <Save className="w-3.5 h-3.5 text-[var(--arv-info)]" />
                <span>Save Project Snapshot</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onNewProject?.();
                  setShowProjectsMenu(false);
                }}
                className={`w-full min-h-[44px] flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-[var(--arv-brand-violet)] hover:bg-arvdoul-purple/10 transition-colors font-medium ${focusRing}`}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Project</span>
              </button>

              {savedProjects && savedProjects.length > 0 && (
                <>
                  <div className={`my-1 border-t ${isDark ? 'border-white/10' : 'border-arv-line'}`} />
                  <div className="px-3 py-1 text-[10px] text-arv-ink-muted uppercase font-semibold">Recent Projects</div>
                  <div className="max-h-40 overflow-y-auto space-y-0.5">
                    {savedProjects.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onLoadProject?.(p);
                          setShowProjectsMenu(false);
                        }}
                        className={`w-full min-h-[44px] flex items-center justify-between px-3 py-2 rounded-xl text-xs text-left ${focusRing} ${
                          isDark ? 'text-arv-ink-muted hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                        }`}
                      >
                        <div className="flex items-center gap-2 truncate">
                          <FolderOpen className="w-3.5 h-3.5 text-[var(--arv-info)] shrink-0" />
                          <span className="truncate">{p.name || 'Untitled'}</span>
                        </div>
                        <span className="text-[10px] text-arv-ink-muted shrink-0 tabular-nums">{formatSavedAt(p.updatedAt)}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Right Actions: Undo, Redo, Aspect Ratio, Export */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Undo */}
        <button
          id="editor-undo-btn"
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
          className={`hidden sm:flex min-w-[44px] min-h-[44px] rounded-full items-center justify-center transition-all ${focusRing} ${
            canUndo
              ? `${iconBtnClass} active:scale-95`
              : `${isDark ? 'text-arv-ink-secondary' : 'text-arv-ink-muted'} bg-transparent cursor-not-allowed opacity-50`
          }`}
        >
          <Undo2 className="w-4 h-4" />
        </button>

        {/* Redo */}
        <button
          id="editor-redo-btn"
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          aria-label="Redo"
          title="Redo (Ctrl+Shift+Z)"
          className={`hidden sm:flex min-w-[44px] min-h-[44px] rounded-full items-center justify-center transition-all ${focusRing} ${
            canRedo
              ? `${iconBtnClass} active:scale-95`
              : `${isDark ? 'text-arv-ink-secondary' : 'text-arv-ink-muted'} bg-transparent cursor-not-allowed opacity-50`
          }`}
        >
          <Redo2 className="w-4 h-4" />
        </button>

        {/* Aspect Ratio Selector */}
        <div className="relative" ref={aspectRef}>
          <button
            id="editor-aspect-btn"
            type="button"
            onClick={() => setShowAspectMenu((prev) => !prev)}
            aria-label="Canvas aspect ratio"
            aria-expanded={showAspectMenu}
            aria-haspopup="menu"
            title="Aspect Ratio & Framing"
            className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-all active:scale-95 ${focusRing} ${iconBtnClass}`}
          >
            <Crop className="w-4 h-4" />
          </button>

          <AnimatePresence>
            {showAspectMenu && (
              <motion.div
                role="menu"
                aria-label="Canvas aspect ratio presets"
                initial={{ opacity: 0, y: 8, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96 }}
                className={`absolute right-0 top-full mt-2 w-56 rounded-2xl backdrop-blur border shadow-2xl p-2 z-50 ${menuPanelClass}`}
              >
                <div className="px-3 py-1 text-[11px] font-semibold text-arv-ink-muted uppercase">Canvas Aspect Ratio</div>
                <div className="space-y-1 mt-1">
                  {RESOLUTION_PRESETS.map((preset) => {
                    const isSelected = currentResolution?.id === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        onClick={() => {
                          onSelectResolution?.(preset);
                          setShowAspectMenu(false);
                        }}
                        className={`w-full min-h-[44px] flex items-center justify-between px-3 py-2 rounded-xl text-xs transition-colors ${focusRing} ${
                          isSelected
                            ? 'bg-arvdoul-purple/20 text-[var(--arv-brand-violet)] font-semibold border border-arvdoul-purple/40'
                            : menuItemHover
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span className={`text-[11px] px-1.5 py-0.5 rounded font-mono font-bold tabular-nums ${isDark ? 'bg-white/10' : 'bg-arv-surface-secondary text-arv-ink'}`}>
                            {preset.aspect}
                          </span>
                          <span>{preset.name}</span>
                        </span>
                        {isSelected && <Check className="w-3.5 h-3.5 text-[var(--arv-brand-violet)]" />}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Primary Export Button */}
        <button
          id="editor-export-btn"
          type="button"
          onClick={onExportClick}
          className={`relative group flex items-center gap-1.5 min-h-[44px] px-4 sm:px-5 rounded-full bg-arvdoul-gradient hover:opacity-95 text-onmedia font-semibold text-xs sm:text-sm shadow-sm transition-all duration-200 active:scale-95 border border-white/20 ${focusRing}`}
        >
          <Upload className="w-4 h-4 stroke-[2.5]" />
          <span>Export</span>
        </button>
      </div>
    </header>
  );
}

EditorHeader.propTypes = {
  projectName: PropTypes.string,
  onProjectNameChange: PropTypes.func,
  onClose: PropTypes.func.isRequired,
  canUndo: PropTypes.bool,
  canRedo: PropTypes.bool,
  onUndo: PropTypes.func,
  onRedo: PropTypes.func,
  currentResolution: PropTypes.object,
  onSelectResolution: PropTypes.func,
  onExportClick: PropTypes.func.isRequired,
  onSaveProject: PropTypes.func,
  onNewProject: PropTypes.func,
  savedProjects: PropTypes.array,
  onLoadProject: PropTypes.func,
};
