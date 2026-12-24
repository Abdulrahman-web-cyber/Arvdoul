/**
 * Guide contract: human-readable, actionable, empathetic, consistent.
 * Renders role="alert" so screen readers announce the failure, and a retry
 * action when provided.
 */

import Button from './Button.jsx';
import { AlertTriangle } from 'lucide-react';

/**
 * @param {Object} props
 * @param {string} props.title - human-readable error title
 * @param {string} [props.message] - actionable explanation
 * @param {Function} [props.onRetry] - retry handler (renders a Retry button)
 * @param {string} [props.retryLabel='Retry']
 * @param {string} [props.className]
 */
export default function ErrorState({ title, message, onRetry, retryLabel = 'Retry', className = '' }) {
  return (
    <div
      role="alert"
      className={`flex flex-col items-center justify-center text-center px-6 py-14 ${className}`}
    >
      <div aria-hidden="true" className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] text-[var(--arv-error)] dark:text-[var(--arv-error)]">
        <AlertTriangle className="h-6 w-6" />
      </div>
      <h3 className="arv-type-component">{title}</h3>
      {message && (
        <p className="arv-type-secondary mt-1.5 max-w-sm">{message}</p>
      )}
      {onRetry && (
        <div className="mt-5">
          <Button variant="outline" size="md" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
