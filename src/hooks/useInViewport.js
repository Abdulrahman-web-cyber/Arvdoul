import { useEffect, useRef, useState } from 'react';

/**
 * Returns [ref, hasEnteredViewport]. Once the element has been near the
 * viewport it stays true, so deferred data loads do not restart when the user
 * scrolls away and back.
 */
export default function useInViewport({ rootMargin = '200px', threshold = 0 } = {}) {
  const ref = useRef(null);
  const [hasEntered, setHasEntered] = useState(false);

  useEffect(() => {
    if (hasEntered) return undefined;
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setHasEntered(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setHasEntered(true);
          observer.disconnect();
        }
      },
      { rootMargin, threshold }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasEntered, rootMargin, threshold]);

  return [ref, hasEntered];
}
