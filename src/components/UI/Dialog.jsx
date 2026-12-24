// src/components/UI/Dialog.jsx

/**
 * ARVDOUL DESIGN SYSTEM — ACCESSIBLE DIALOG (MODAL)
 *
 * Guide Part II coverage:
 *   - traps focus inside the dialog
 *   - restores focus to the trigger on close
 *   - Escape closes
 *   - announces itself (role="dialog", aria-modal, aria-labelledby)
 *   - size variants: sm, md, lg, fullscreen
 *   - overlay + close button; reduced motion via global tokens.css
 *     kill-switch (CSS transitions collapse automatically)
 */

import { useId } from 'react';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';

const SIZES = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-2xl',
  fullscreen: 'max-w-none w-full h-[100dvh] rounded-none',
};

/**
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {Function} props.onClose
 * @param {string} props.title - dialog title (aria-labelledby)
 * @param {'sm'|'md'|'lg'|'fullscreen'} [props.size]
 * @param {boolean} [props.showCloseButton=true]
 * @param {boolean} [props.closeOnOverlayClick=true]
 */
export const Dialog = ({
  isOpen,
  onClose,
  title,
  size = 'md',
  showCloseButton = true,
  closeOnOverlayClick = true,
  children,
  className = '',
}) => {
  const titleId = useId();
  const { dialogRef, handleKeyDown } = useDialogA11y({ open: isOpen, onClose });

  if (!isOpen) return null;
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center p-0 pt-20 pb-24 sm:p-4">
      {/* Overlay */}
      <div
        aria-hidden="true"
        onClick={closeOnOverlayClick ? onClose : undefined}
        className="absolute inset-0 arv-media-overlay transition-opacity duration-200"
      />

      {/* Dialog */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={cn(
          'relative w-full arv-glass-f text-arv-ink dark:text-arv-ink',
          'rounded-t-3xl sm:rounded-3xl',
          'shadow-dialog outline-none',
          'max-h-[90dvh] overflow-y-auto overscroll-contain',
          'transition-all duration-200 ease-out',
          SIZES[size] || SIZES.md,
          className
        )}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 pt-4 pb-3 arv-glass-a border-x-0 border-t-0 rounded-t-3xl">
          <h2
            id={titleId}
            className="text-base font-bold text-arv-ink dark:text-arv-ink truncate"
          >
            {title}
          </h2>
          {showCloseButton && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="p-2 rounded-full text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-arv-ink-muted hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5">{children}</div>
      </div>
    </div>,
    document.body
  );
};

export default Dialog;
