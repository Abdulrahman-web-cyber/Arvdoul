// src/components/Shared/LazyImage.jsx
//
// The single image primitive for the app. Every content image routes here so:
//   - offscreen images are deferred (`loading="lazy"`) and decoded off the
//     main thread (`decoding="async"`);
//   - priority images set `loading="eager"` and `fetchPriority="high"` while
//     respecting bounded LRU media cache + `messaging.mediaAutoDownload`;
//   - an `aspectRatio` (e.g. '16 / 9', '1 / 1') reserves the box up-front;
//   - a missing or broken source renders an honest neutral placeholder.

import { useState, useEffect, forwardRef } from 'react';
import { ImageOff } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  isImageCached,
  isImageRecentlyFailed,
  markImageCached,
  markImageFailed,
  prefetchImage,
} from '../../utils/mediaCache.js';
import { settingsService } from '../../services/settingsService.js';

function Placeholder({ className, wrapperClassName }) {
  return (
    <div
      className={cn(
        'flex items-center justify-center bg-slate-200/70 dark:bg-white/5 text-slate-400 dark:text-slate-500',
        wrapperClassName,
        className
      )}
      aria-hidden="true"
    >
      <ImageOff className="h-1/3 w-1/3 max-h-8 max-w-8 opacity-60" />
    </div>
  );
}

export const LazyImage = forwardRef(function LazyImage({
  src,
  alt = '',
  className,
  wrapperClassName,
  aspectRatio,
  loading: loadingProp = 'lazy',
  decoding = 'async',
  priority = false,
  fallback,
  onError,
  onLoad,
  ...rest
}, ref) {
  const [failed, setFailed] = useState(() => Boolean(src && isImageRecentlyFailed(src)));

  useEffect(() => {
    setFailed(Boolean(src && isImageRecentlyFailed(src)));
  }, [src]);

  useEffect(() => {
    if (!failed || !src || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const handleOnline = () => {
      setFailed(false);
    };
    window.addEventListener('online', handleOnline, { once: true });
    return () => window.removeEventListener('online', handleOnline);
  }, [failed, src]);

  useEffect(() => {
    if (!src || !priority || isImageCached(src)) return;
    let uid = null;
    try {
      uid = typeof window !== 'undefined'
        ? (window.localStorage.getItem('arvdoul_uid') || window.localStorage.getItem('uid'))
        : null;
    } catch {
      uid = null;
    }
    const autoDownloadPref = uid
      ? (settingsService.getCachedSettings(uid)?.messaging?.mediaAutoDownload || 'always')
      : 'always';
    void prefetchImage(src, { autoDownloadPref });
  }, [src, priority]);

  const resolvedFallback =
    fallback !== undefined ? fallback : <Placeholder className={className} wrapperClassName={wrapperClassName} />;

  if (!src || failed) {
    return resolvedFallback;
  }

  const handleLoad = (event) => {
    const img = event?.currentTarget;
    markImageCached(src, { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 });
    onLoad?.(event);
  };

  const handleError = (event) => {
    markImageFailed(src);
    setFailed(true);
    onError?.(event);
  };

  const loading = priority ? 'eager' : loadingProp;

  const image = (
    <img
      ref={ref}
      src={src}
      alt={alt}
      loading={loading}
      decoding={decoding}
      fetchpriority={priority ? 'high' : undefined}
      onError={handleError}
      onLoad={handleLoad}
      className={className}
      {...rest}
    />
  );

  if (aspectRatio) {
    return (
      <div className={cn('overflow-hidden', wrapperClassName)} style={{ aspectRatio }}>
        {image}
      </div>
    );
  }

  return image;
});

export default LazyImage;
