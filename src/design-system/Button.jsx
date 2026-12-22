/**
 * Exhaustive variant/state coverage:
 *   variants: primary (brand gradient), secondary, ghost, outline, destructive, success
 *   sizes:    sm, md, lg
 *   states:   loading, disabled, hover, focus-visible, active
 *   a11y:     real <button>, aria-disabled, aria-busy, focus ring, keyboard native
 * No hardcoded brand hex values - surfaces come from the design tokens.
 */

import { cn } from '../lib/utils.js';

const VARIANTS = {
  primary:
    'bg-arvdoul-gradient text-white border border-white/15 shadow-sm hover:brightness-[1.04] active:brightness-95',
  secondary:
    'bg-[var(--arv-surface-raised)] text-[var(--arv-text-primary)] border border-[var(--arv-border-subtle)] hover:bg-[var(--arv-surface-inset)]',
  ghost:
    'text-[var(--arv-text-secondary)] hover:bg-[var(--arv-surface-inset)]',
  outline:
    'border border-[var(--arv-border-strong)] text-arvdoul-purple dark:text-purple-300 hover:bg-arvdoul-purple/10',
  destructive:
    'bg-red-500 text-white border border-red-400/40 shadow-sm hover:bg-red-600',
  success:
    'bg-emerald-500 text-white border border-emerald-400/40 shadow-sm hover:bg-emerald-600',
};

const SIZES = {
  sm: 'min-h-[var(--arv-size-touch)] px-3.5 py-2 text-xs rounded-lg gap-1.5',
  md: 'min-h-12 px-5 py-2.5 text-sm rounded-xl gap-2',
  lg: 'min-h-14 px-6 py-3 text-base rounded-xl gap-2.5',
};

/**
 * @param {Object} props
 * @param {'primary'|'secondary'|'ghost'|'outline'|'destructive'|'success'} [props.variant]
 * @param {'sm'|'md'|'lg'} [props.size]
 * @param {boolean} [props.loading]
 * @param {boolean} [props.disabled]
 * @param {string} [props.loadingLabel] - aria label for screen readers while loading
 */
export default function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  loadingLabel = 'Loading',
  children,
  className,
  type = 'button',
  ...rest
}) {
  const isDisabled = disabled || loading;
  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-disabled={isDisabled || undefined}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      className={cn(
        'inline-flex items-center justify-center font-semibold select-none',
        'transition-[transform,background-color,border-color,filter] duration-150 active:scale-[0.98]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2',
        'focus-visible:ring-[var(--arv-focus-ring)] focus-visible:ring-offset-[var(--arv-canvas)]',
        'disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100',
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...rest}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin"
        />
      )}
      <span className={loading ? 'sr-only' : undefined}>{children}</span>
      {loading && <span className="sr-only">{loadingLabel}</span>}
    </button>
  );
}
