// src/screens/VideoEditor/components/ActionRibbon.jsx

import PropTypes from 'prop-types';
import {
  Scissors, SplitSquareVertical, Layers, Palette, Sliders, Music,
  Type, Smile, PenTool, Sparkles, Gauge, Shield, Wand2, Grid
} from 'lucide-react';
import { useTheme } from '../../../context/ThemeContext';

export const ACTION_TOOLS = [
  { id: 'trim', label: 'Trim', icon: Scissors },
  { id: 'split', label: 'Split', icon: SplitSquareVertical },
  { id: 'transition', label: 'Transition', icon: Layers },
  { id: 'filters', label: 'Filters', icon: Palette },
  { id: 'adjust', label: 'Adjust', icon: Sliders },
  { id: 'audio', label: 'Audio', icon: Music },
  { id: 'text', label: 'Text', icon: Type },
  { id: 'stickers', label: 'Stickers', icon: Smile },
  { id: 'draw', label: 'Draw', icon: PenTool },
  { id: 'effects', label: 'Effects', icon: Sparkles },
  { id: 'speed', label: 'Speed', icon: Gauge },
  { id: 'stabilize', label: 'Stabilize', icon: Shield },
  { id: 'ai', label: 'AI Tools', icon: Wand2 },
  { id: 'more', label: 'More', icon: Grid },
];

export default function ActionRibbon({
  activeTool = 'trim',
  onSelectTool,
}) {
  const { isDark } = useTheme();

  return (
    <div className="w-full overflow-x-auto py-0.5 scrollbar-none" role="toolbar" aria-label="Editing tools">
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-max px-1">
        {ACTION_TOOLS.map((tool) => {
          const Icon = tool.icon;
          const isActive = activeTool === tool.id;

          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => onSelectTool?.(tool.id)}
              aria-pressed={isActive}
              className={`group flex flex-col items-center justify-center min-w-[64px] min-h-[48px] sm:min-w-[72px] py-1.5 px-2.5 rounded-2xl transition-all duration-200 active:scale-95 select-none border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                isActive
                  ? 'bg-arvdoul-gradient text-onmedia font-bold shadow-sm border-white/25 ring-1 ring-white/20'
                  : isDark
                    ? 'bg-white/5 hover:bg-white/10 text-arv-ink-muted hover:text-onmedia border-white/5'
                    : 'bg-arv-surface-inset hover:bg-[var(--arv-surface-pressed)] text-arv-ink hover:text-arv-ink border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
              }`}
            >
              <Icon
                className={`w-4 h-4 sm:w-5 sm:h-5 mb-1 ${
                  isActive
                    ? 'text-onmedia'
                    : isDark
                      ? 'text-arv-ink-muted group-hover:text-onmedia'
                      : 'text-arv-ink-secondary group-hover:text-arv-ink'
                }`}
              />
              <span className="text-[11px] sm:text-xs tracking-tight">{tool.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

ActionRibbon.propTypes = {
  activeTool: PropTypes.string,
  onSelectTool: PropTypes.func,
};
