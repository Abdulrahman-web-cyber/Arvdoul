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
  className = '',
  children = null,
}) {
  const { isDark } = useTheme();
  const { tier, blurEnabled } = useAdaptiveMaterial();

  return (
    <div
      data-material-tier={tier}
      className={cn(
        'sticky top-0 z-30 flex items-center gap-3 border-b px-4 py-3',
        blurEnabled ? 'backdrop-blur-xl' : '',
        isDark
          ? (blurEnabled ? 'border-white/[0.08] bg-[#050B24]/95' : 'border-white/[0.08] bg-[#050B24]')
          : (blurEnabled ? 'border-slate-200 bg-white/95' : 'border-slate-200 bg-white'),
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
            isDark ? 'text-white hover:bg-white/10' : 'text-slate-900 hover:bg-slate-100',
          )}
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className={cn('truncate text-lg font-semibold', isDark ? 'text-white' : 'text-slate-900')}>
          {title}
        </h1>
        {subtitle && (
          <p className={cn('truncate text-xs', isDark ? 'text-slate-400' : 'text-slate-600')}>
            {subtitle}
          </p>
        )}
      </div>
      {actions}
      {children}
    </div>
  );
}
