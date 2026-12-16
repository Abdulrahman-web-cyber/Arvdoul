// src/hooks/useBodyScrollLock.js
//
// Ref-counted body scroll lock. Sheets used to save/restore
// `document.body.style.overflow` by hand, and a child sheet closed its parent's
// lock (PostOptionsDrawer restored `''` instead of the previous value), so the
// page scrolled behind an open sheet. One counter, one restore.

import { useEffect } from 'react';

let lockCount = 0;
let previousOverflow = '';

export function acquireBodyScrollLock() {
  if (typeof document === 'undefined') return () => {};
  if (lockCount === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
      document.body.style.overflow = previousOverflow;
    }
  };
}

/** Locks body scroll while `active` is true. */
export function useBodyScrollLock(active = true) {
  useEffect(() => {
    if (!active) return undefined;
    return acquireBodyScrollLock();
  }, [active]);
}

/** Test-only: current lock depth. */
export function __getBodyScrollLockCount() {
  return lockCount;
}

export default useBodyScrollLock;
