import { useCallback, useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

// Every open dialog pushes a token so only the topmost overlay can handle
// Escape/Tab. A nested confirm sheet inside a menu would otherwise close the
// parent and trap focus in both at once.
const openDialogs = [];

let scrollLockCount = 0;
let scrollLockPrevious = '';

function acquireScrollLock() {
  if (typeof document === 'undefined') return false;
  if (scrollLockCount === 0) scrollLockPrevious = document.body.style.overflow;
  scrollLockCount += 1;
  document.body.style.overflow = 'hidden';
  return true;
}

function releaseScrollLock() {
  if (typeof document === 'undefined') return;
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) document.body.style.overflow = scrollLockPrevious;
}

function focusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
}

/**
 * Accessible modal/sheet behavior shared by the dialog primitives and the
 * hand-rolled overlays that predate them.
 *
 * @param {Object} options
 * @param {boolean} options.open
 * @param {Function} options.onClose
 * @param {boolean} [options.closeOnEscape=true]
 * @param {boolean} [options.lockScroll=true]
 * @param {boolean} [options.restoreFocus=true]
 * @param {React.RefObject<HTMLElement>} [options.initialFocusRef]
 */
export function useDialogA11y({
  open,
  onClose,
  closeOnEscape = true,
  lockScroll = true,
  restoreFocus = true,
  initialFocusRef = null,
} = {}) {
  const dialogRef = useRef(null);
  const tokenRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;

    const token = Symbol('dialog');
    tokenRef.current = token;
    openDialogs.push(token);
    const previouslyFocused = document.activeElement;
    const holdsScrollLock = lockScroll ? acquireScrollLock() : false;

    const frame = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(() => {
        const target = initialFocusRef?.current || focusableElements(dialogRef.current)[0] || dialogRef.current;
        target?.focus?.();
      })
      : null;

    const handleDocumentKeyDown = (event) => {
      if (event.key !== 'Escape' || !closeOnEscape) return;
      if (openDialogs[openDialogs.length - 1] !== token) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current?.();
    };

    document.addEventListener('keydown', handleDocumentKeyDown);

    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      const index = openDialogs.lastIndexOf(token);
      if (index >= 0) openDialogs.splice(index, 1);
      if (tokenRef.current === token) tokenRef.current = null;
      if (frame !== null) window.cancelAnimationFrame(frame);
      if (holdsScrollLock) releaseScrollLock();
      if (restoreFocus && previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
    };
  }, [open, closeOnEscape, lockScroll, restoreFocus, initialFocusRef]);

  const handleKeyDown = useCallback((event) => {
    if (event.key !== 'Tab') return;
    if (!tokenRef.current || openDialogs[openDialogs.length - 1] !== tokenRef.current) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusables = focusableElements(dialog);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    // A Tab event that started inside a nested overlay belongs to that overlay.
    if (!dialog.contains(event.target)) return;

    event.preventDefault();
    const currentIndex = focusables.indexOf(document.activeElement);
    const nextIndex = event.shiftKey
      ? (currentIndex <= 0 ? focusables.length - 1 : currentIndex - 1)
      : (currentIndex === -1 || currentIndex === focusables.length - 1 ? 0 : currentIndex + 1);
    focusables[nextIndex].focus();
  }, []);

  return { dialogRef, handleKeyDown };
}

export default useDialogA11y;
