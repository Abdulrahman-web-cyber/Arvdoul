import { useEffect, useMemo, useState } from 'react';
import { getAdaptiveTuning, syncAdaptiveDocumentAttributes } from '../utils/deviceCapabilities.js';

const REDUCED_TRANSPARENCY_QUERY = '(prefers-reduced-transparency: reduce)';

export function resolveMaterialTier({ isLiteMode, enableBackdropBlur, reducedTransparency }) {
  if (reducedTransparency) return 'solid';
  if (isLiteMode || !enableBackdropBlur) return 'frosted';
  return 'liquid';
}

function readReducedTransparency() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(REDUCED_TRANSPARENCY_QUERY).matches;
}

export function useAdaptiveMaterial() {
  const [reducedTransparency, setReducedTransparency] = useState(readReducedTransparency);
  const [tuning, setTuning] = useState(getAdaptiveTuning);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(REDUCED_TRANSPARENCY_QUERY);
    const onChange = (event) => setReducedTransparency(event.matches);
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onChange = () => setTuning(getAdaptiveTuning());
    window.addEventListener('arvdoul-litemode-change', onChange);
    return () => window.removeEventListener('arvdoul-litemode-change', onChange);
  }, []);

  useEffect(() => {
    if (typeof syncAdaptiveDocumentAttributes === 'function') {
      syncAdaptiveDocumentAttributes(tuning);
    }
  }, [tuning, reducedTransparency]);

  return useMemo(() => {
    return {
      tier: resolveMaterialTier({
        isLiteMode: tuning.isLiteMode,
        enableBackdropBlur: tuning.enableBackdropBlur,
        reducedTransparency,
      }),
      isLiteMode: tuning.isLiteMode,
      motionEnabled: tuning.enableComplexMotion,
      blurEnabled: tuning.enableBackdropBlur && !reducedTransparency,
      reducedTransparency,
      overscanPx: tuning.overscanPx,
    };
  }, [reducedTransparency, tuning]);
}

export default useAdaptiveMaterial;
