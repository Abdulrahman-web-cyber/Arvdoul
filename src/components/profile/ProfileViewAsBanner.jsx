// src/components/profile/ProfileViewAsBanner.jsx
//
// Persistent floating banner for View As perspective simulation.
// Adheres strictly to Zero-Pill discipline, heraldic dignity, and reactive state management.

import { memo } from "react";
import { Eye, Users, UserCheck, ShieldCheck, X } from "lucide-react";
import { cn } from '../../lib/utils';

const PERSPECTIVE_OPTIONS = [
  { id: 'public', label: 'Public Visitor', icon: Users },
  { id: 'follower', label: 'Follower', icon: UserCheck },
  { id: 'connection', label: 'Mutual Friend', icon: ShieldCheck },
];

export const ProfileViewAsBanner = memo(({
  viewAs = 'public',
  onViewAsChange,
  onExit,
}) => {
  if (viewAs === 'owner') return null;

  const currentOption = PERSPECTIVE_OPTIONS.find((p) => p.id === viewAs) || PERSPECTIVE_OPTIONS[0];

  return (
    <aside
      aria-label="Perspective preview indicator"
      className="fixed bottom-5 inset-x-3 sm:inset-x-6 z-50 max-w-2xl mx-auto animate-in slide-in-from-bottom-5 duration-200"
    >
      <div className={cn(
        "relative rounded-2xl p-3 sm:p-4 border backdrop-blur shadow-2xl transition-all",
        "bg-[color-mix(in_srgb,var(--arv-canvas)_88%,transparent)] text-onmedia border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] shadow-black/50",
        "flex flex-col sm:flex-row items-center justify-between gap-3"
      )}>
        {/* Glow accent hairline */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-[color-mix(in_srgb,var(--arv-warning)_60%,transparent)] to-transparent"
        />

        {/* Perspective Status Indicator */}
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="relative shrink-0 w-9 h-9 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_40%,transparent)] text-[var(--arv-warning)] flex items-center justify-center">
            <Eye className="w-5 h-5" />
            <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[var(--arv-warning)] ring-2 ring-[var(--arv-canvas)]" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold tracking-wide text-[var(--arv-warning)]">
                Viewing As
              </span>
              <span className="text-arv-ink-secondary">·</span>
              <span className="text-xs font-bold text-onmedia truncate">
                {currentOption.label}
              </span>
            </div>
            <p className="text-[11px] text-arv-ink-muted leading-tight truncate">
              Previewing exact profile &amp; privacy boundaries
            </p>
          </div>
        </div>

        {/* Perspective Switcher Buttons & Exit Action */}
        <div className="flex items-center justify-between sm:justify-end gap-2 w-full sm:w-auto shrink-0">
          {/* Quick Perspective Toggles */}
          <div className="flex items-center bg-white/[0.06] p-1 rounded-xl border border-white/10 gap-1">
            {PERSPECTIVE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const isSelected = viewAs === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onViewAsChange?.(opt.id)}
                  className={cn(
                    "flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer",
                    isSelected
                      ? "bg-[var(--arv-warning)] text-arv-ink shadow-sm"
                      : "text-arv-ink-muted hover:text-onmedia hover:bg-white/[0.05]"
                  )}
                  title={`Switch to ${opt.label}`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">{opt.label.split(' ')[0]}</span>
                </button>
              );
            })}
          </div>

          {/* Instant Exit Button */}
          <button
            type="button"
            onClick={onExit}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[color-mix(in_srgb,var(--arv-error)_90%,transparent)] hover:bg-[var(--arv-error)] text-onmedia shadow-md active:scale-95 transition-all cursor-pointer shrink-0"
            title="Exit View As and return to Owner View"
          >
            <X className="w-3.5 h-3.5" />
            <span>Exit</span>
          </button>
        </div>
      </div>
    </aside>
  );
});

ProfileViewAsBanner.displayName = 'ProfileViewAsBanner';
export default ProfileViewAsBanner;
