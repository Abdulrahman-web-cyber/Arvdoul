import { memo } from "react";
import { createPortal } from "react-dom";
import { Eye, ShieldCheck, UserCheck, Users, X, Check } from "lucide-react";
import { cn } from '../../lib/utils';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const PERSPECTIVES = [
  {
    id: 'owner',
    title: 'Owner View',
    subtitle: 'Standard Master View',
    description: 'Full creator controls, private analytics, wallet balance, and editing tools.',
    icon: ShieldCheck,
    badgeColor: 'bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)]',
  },
  {
    id: 'public',
    title: 'Public Visitor',
    subtitle: 'World-Visible Perspective',
    description: 'How non-followers and public guests experience your profile and privacy boundaries.',
    icon: Users,
    badgeColor: 'bg-[color-mix(in_srgb,var(--arv-info)_10%,transparent)] text-[var(--arv-info)] border-[color-mix(in_srgb,var(--arv-info)_20%,transparent)]',
  },
  {
    id: 'follower',
    title: 'Follower Perspective',
    subtitle: 'Audience View',
    description: 'How your regular followers see your posts, presence status, and activity.',
    icon: UserCheck,
    badgeColor: 'bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] text-[var(--arv-success)] border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]',
  },
  {
    id: 'connection',
    title: 'Mutual Connection',
    subtitle: 'Close Friends & Peers',
    description: 'Experience granted to mutual friends with reciprocal social privileges.',
    icon: Eye,
    badgeColor: 'bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]',
  },
];

export const ProfilePerspectiveModal = memo(({
  isOpen,
  onClose,
  currentPerspective = 'owner',
  onSelectPerspective,
  theme = 'dark',
}) => {
  const { dialogRef, handleKeyDown } = useDialogA11y({ open: isOpen, onClose });

  if (!isOpen) return null;
  const isDark = theme === 'dark' || theme === 'midnight';

  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4 arv-media-overlay animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="View Profile As"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={cn(
          "relative w-full max-w-md rounded-3xl overflow-hidden shadow-2xl border transition-all",
          isDark ? "bg-[color-mix(in_srgb,var(--arv-canvas)_88%,transparent)] backdrop-blur border-white/[0.10] text-onmedia shadow-[inset_0_1px_0_rgba(255,255,255,0.10),0_14px_40px_rgba(3,7,27,0.55)]" : "bg-white border-arv-line text-arv-ink"
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={cn(
          "px-6 py-5 border-b flex items-center justify-between",
          isDark ? "border-white/10 bg-white/[0.02]" : "border-arv-line bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_50%,transparent)]"
        )}>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[color-mix(in_srgb,var(--arv-surface-selected)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center">
              <Eye className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold">View Profile As</h2>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                Preview how your identity appears to different audiences
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-white/10 text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia transition cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* List of perspectives */}
        <div className="p-4 sm:p-5 space-y-2.5">
          {PERSPECTIVES.map((item) => {
            const Icon = item.icon;
            const isSelected = currentPerspective === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectPerspective?.(item.id);
                  onClose();
                }}
                className={cn(
                  "w-full text-left p-3.5 rounded-2xl border transition-all flex items-start gap-3.5 group cursor-pointer",
                  isSelected
                    ? (isDark
                        ? "bg-white/[0.08] border-arvdoul-purple/50 shadow-xs"
                        : "bg-arvdoul-purple/[0.06] border-arvdoul-purple/40 shadow-xs")
                    : (isDark
                        ? "bg-white/[0.02] border-white/5 hover:bg-white/[0.05] hover:border-white/10"
                        : "bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_60%,transparent)] border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-surface-hover)_80%,transparent)]")
                )}
              >
                <div className={cn(
                  "p-2 rounded-xl shrink-0 mt-0.5 border transition-transform group-hover:scale-105",
                  item.badgeColor
                )}>
                  <Icon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-arv-ink dark:text-onmedia">
                      {item.title}
                    </span>
                    {isSelected && (
                      <span className="flex items-center gap-1 text-[11px] font-bold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]">
                        <Check className="w-3.5 h-3.5" />
                        Active
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5 leading-snug">
                    {item.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {/* Footer */}
        <div className={cn(
          "px-6 py-3.5 border-t text-center text-xs text-arv-ink-secondary dark:text-arv-ink-secondary",
          isDark ? "border-white/10 bg-white/[0.01]" : "border-arv-line bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_30%,transparent)]"
        )}>
          Simulations reflect real capability rules and privacy boundaries.
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

ProfilePerspectiveModal.displayName = 'ProfilePerspectiveModal';
export default ProfilePerspectiveModal;
