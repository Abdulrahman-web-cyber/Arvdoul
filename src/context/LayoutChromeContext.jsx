// src/context/LayoutChromeContext.jsx
// Shared layout chrome context so route screens know whether MainLayout's
// TopAppBar is mounted and can suppress BottomNav when full-screen studios,
// media editors, or viewers are open inside standard routes.

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';

const LayoutChromeContext = createContext({
  hasTopAppBar: false,
  bottomNavSuppressed: false,
  setBottomNavSuppression: () => {},
});

export function LayoutChromeProvider({ hasTopAppBar = false, children }) {
  const [suppressedIds, setSuppressedIds] = useState(() => new Set());

  const setBottomNavSuppression = useCallback((id, active) => {
    if (!id) return;
    setSuppressedIds((prev) => {
      const has = prev.has(id);
      if (active && has) return prev;
      if (!active && !has) return prev;
      const next = new Set(prev);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const bottomNavSuppressed = suppressedIds.size > 0;

  const value = useMemo(() => ({
    hasTopAppBar,
    bottomNavSuppressed,
    setBottomNavSuppression,
  }), [hasTopAppBar, bottomNavSuppressed, setBottomNavSuppression]);

  return (
    <LayoutChromeContext.Provider value={value}>
      {children}
    </LayoutChromeContext.Provider>
  );
}

export function useLayoutChrome() {
  return useContext(LayoutChromeContext);
}

/**
 * Suppresses mobile BottomNav (and its extra bottom shell padding) while
 * `active` is true (e.g., ImageEditor, Collage, FullscreenViewer, VideoEditor,
 * or StoriesScreen full-screen story playback). Safe if called outside provider.
 */
export function useSuppressBottomNav(active = true) {
  const { setBottomNavSuppression } = useLayoutChrome();
  const id = useId();

  useEffect(() => {
    if (!setBottomNavSuppression) return undefined;
    setBottomNavSuppression(id, Boolean(active));
    return () => {
      setBottomNavSuppression(id, false);
    };
  }, [id, active, setBottomNavSuppression]);
}

export default LayoutChromeContext;
