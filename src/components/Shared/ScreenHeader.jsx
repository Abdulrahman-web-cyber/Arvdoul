import { ArrowLeft } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

export default function ScreenHeader({
  title,
  subtitle = null,
  onBack,
  backLabel = 'Go back',
  actions = null,
  hideTitle = false,
  className = '',
  children = null,
}) {
  const { isDark } = useTheme();
  const { tier, blurEnabled } = useAdaptiveMaterial();

  return (
    <div
      data-material-tier={tier}
      className={cn(
        hideTitle
          ? 'flex items-center justify-end gap-3 pb-2'
          : 'sticky top-0 z-30 flex items-center gap-3 border-b px-4 py-3',
        !hideTitle && (blurEnabled ? 'backdrop-blur' : ''),
        !hideTitle && (isDark
          ? (blurEnabled ? 'border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-surface-inset)_95%,transparent)]' : 'border-white/[0.08] bg-arv-surface-inset')
          : (blurEnabled ? 'border-arv-line bg-white/95' : 'border-arv-line bg-white')),
        className,
      )}
    >
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel}
          className={cn(
            'flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark ? 'text-onmedia hover:bg-white/10' : 'text-arv-ink hover:bg-[var(--arv-surface-hover)]',
          )}
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      {!hideTitle && (
        <div className="min-w-0 flex-1">
          <h1 className={cn('truncate text-lg font-semibold', isDark ? 'text-onmedia' : 'text-arv-ink')}>
            {title}
          </h1>
          {subtitle && (
            <p className={cn('truncate text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
              {subtitle}
            </p>
          )}
        </div>
      )}
      {actions}
      {children}
    </div>
  );
}
