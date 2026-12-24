/**
 * Canonical "you are not allowed to see this" surface.
 *
 * Every admin/restricted screen used to hand-roll the same "Access Denied" card
 * (three identical copies), each with a different button style. This is the one
 * implementation: a `role="alert"` region with a heading, an explanation and a
 * single safe exit action, so a denied render is announced to assistive tech and
 * looks identical everywhere.
 *
 * @param {Object} props
 * @param {string} [props.title='Access Denied']
 * @param {string} [props.message='Admin privileges required.']
 * @param {Function} [props.onGoHome] - invoked by the exit action
 * @param {string} [props.actionLabel='Go Home']
 * @param {string} [props.className]
 */

import Button from './Button.jsx';
import { Lock } from 'lucide-react';
import { useTheme } from '../context/ThemeContext.jsx';
import { brandCanvasBackground } from './tokens.js';

export default function PermissionDenied({
  title = 'Access Denied',
  message = 'Admin privileges required.',
  onGoHome,
  actionLabel = 'Go Home',
  className = '',
}) {
  const { isDark } = useTheme();
  return (
    <div
      role="alert"
      className={`min-h-[100dvh] flex items-center justify-center px-4 py-10 ${className}`}
      style={{ background: brandCanvasBackground(isDark) }}
    >
      <div className="arv-glass-f w-full max-w-md rounded-3xl p-8 text-center text-arv-ink">
        <div
          aria-hidden="true"
          className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]"
        >
          <Lock className="h-7 w-7" />
        </div>
        <h2 className="text-2xl font-extrabold tracking-tight">{title}</h2>
        <p className="mt-2 text-sm leading-relaxed text-arv-ink-secondary">{message}</p>
        {onGoHome && (
          <div className="mt-6 flex justify-center">
            <Button variant="primary" size="md" onClick={onGoHome}>
              {actionLabel}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
