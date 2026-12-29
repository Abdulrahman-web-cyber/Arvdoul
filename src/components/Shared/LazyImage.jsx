// src/components/Shared/LazyImage.jsx
//
// The single image primitive for the app. Every content image routes here so:
//   - offscreen images are deferred (`loading="lazy"`) and decoded off the
//     main thread (`decoding="async"`);
//   - priority images set `loading="eager"` and `fetchPriority="high"` while
//     respecting bounded LRU media cache + `messaging.mediaAutoDownload`;
//   - an `aspectRatio` (e.g. '16 / 9', '1 / 1') reserves the box up-front;
//   - a missing or broken source renders an honest neutral placeholder.

import { useState, useEffect, useRef, forwardRef } from 'react';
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
import {
  isSupabaseStorageUrl,
  isSignedUrlExpiringSoon,
  resolveMediaUrl,
} from '../../services/supabaseMediaClient.js';

function Placeholder({ className, wrapperClassName }) {
  return (
    <div
      className={cn(
        'flex items-center justify-center bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)] dark:bg-white/5 text-arv-ink-muted dark:text-arv-ink-secondary',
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
  postId,
  communityId,
  onError,
  onLoad,
  ...rest
}, ref) {
  const needsAsyncResolve = Boolean(
    src && (String(src).startsWith('supabase://') || isSignedUrlExpiringSoon(src))
  );
  const [resolvedSrc, setResolvedSrc] = useState(() => (needsAsyncResolve ? '' : (src || '')));
  const [failed, setFailed] = useState(() => Boolean(src && !needsAsyncResolve && isImageRecentlyFailed(src)));
  const [retryTick, setRetryTick] = useState(0);
  const retriedRef = useRef(false);

  useEffect(() => {
    let active = true;
    retriedRef.current = false;

    if (!src) {
      setResolvedSrc('');
      setFailed(false);
      return undefined;
    }

    const shouldResolve = String(src).startsWith('supabase://') || isSignedUrlExpiringSoon(src);
    if (!shouldResolve) {
      setResolvedSrc(src);
      setFailed(Boolean(isImageRecentlyFailed(src)));
      return undefined;
    }

    setFailed(false);
    resolveMediaUrl(src, { postId, communityId })
      .then((fresh) => {
        if (!active) return;
        const nextUrl = fresh || (String(src).startsWith('http') ? src : '');
        setResolvedSrc(nextUrl);
        if (!nextUrl) setFailed(true);
      })
      .catch(() => {
        if (!active) return;
        if (String(src).startsWith('http')) {
          setResolvedSrc(src);
        } else {
          setFailed(true);
        }
      });

    return () => {
      active = false;
    };
  }, [src, retryTick, postId, communityId]);

  useEffect(() => {
    if (!failed || !src || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return undefined;
    }
    const handleOnline = () => {
      retriedRef.current = false;
      setFailed(false);
      // A signed/supabase URL resolved to nothing while offline; re-run the
      // resolver now that the network is back instead of leaving a skeleton.
      setRetryTick((tick) => tick + 1);
    };
    window.addEventListener('online', handleOnline, { once: true });
    return () => window.removeEventListener('online', handleOnline);
  }, [failed, src]);

  useEffect(() => {
    const activeSrc = resolvedSrc || src;
    if (!activeSrc || String(activeSrc).startsWith('supabase://') || !priority || isImageCached(activeSrc)) return;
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
    void prefetchImage(activeSrc, { autoDownloadPref });
  }, [resolvedSrc, src, priority]);

  const resolvedFallback =
    fallback !== undefined ? fallback : <Placeholder className={className} wrapperClassName={wrapperClassName} />;

  if (!src || failed) {
    return resolvedFallback;
  }

  if (!resolvedSrc) {
    return (
      <div
        className={cn('bg-[color-mix(in_srgb,var(--arv-surface-secondary)_40%,transparent)] dark:bg-white/5 animate-pulse', wrapperClassName, className)}
        style={aspectRatio ? { aspectRatio } : undefined}
        aria-hidden="true"
      />
    );
  }

  const handleLoad = (event) => {
    const img = event?.currentTarget;
    markImageCached(resolvedSrc, { width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 });
    onLoad?.(event);
  };

  const handleError = (event) => {
    const candidate = resolvedSrc || src;
    if (!retriedRef.current && candidate && isSupabaseStorageUrl(candidate)) {
      retriedRef.current = true;
      resolveMediaUrl(src, { forceRefresh: true, postId, communityId })
        .then((fresh) => {
          if (fresh && fresh !== candidate) {
            setResolvedSrc(fresh);
            return;
          }
          markImageFailed(candidate);
          setFailed(true);
          onError?.(event);
        })
        .catch(() => {
          markImageFailed(candidate);
          setFailed(true);
          onError?.(event);
        });
      return;
    }

    markImageFailed(candidate);
    setFailed(true);
    onError?.(event);
  };

  const loading = priority ? 'eager' : loadingProp;

  const image = (
    <img
      ref={ref}
      src={resolvedSrc}
      alt={alt}
      loading={loading}
      decoding={decoding}
      fetchPriority={priority ? 'high' : undefined}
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
