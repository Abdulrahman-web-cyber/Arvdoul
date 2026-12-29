// src/hooks/useHlsVideo.js
//
// Production Mux + HLS playback hook for Arvdoul Sparks.
// Resolves signed playback URLs via `videoService.getMuxPlaybackUrl`, caches
// short-lived tokens in `useVideoStore`, attaches hls.js with adaptive bitrate
// & manual quality switching, falls back cleanly for Safari native HLS or
// direct MP4/WebM sources, and recovers from transient network/media errors.

import { logIgnored } from '../utils/logIgnored.js';
import { useEffect, useRef, useState, useCallback } from 'react';
import videoService from '../services/videoService.js';
import { useVideoStore } from '../store/videoStore.js';
import { getDeviceCapabilities, isLiteModeEnabled } from '../utils/deviceCapabilities.js';
import {
  resolveMediaUrl,
  isSignedUrlExpiringSoon,
  isSupabaseStorageUrl,
} from '../services/supabaseMediaClient.js';

const SIGNED_URL_CACHE_MAX_AGE_MS = 50 * 60 * 1000;

const HLS_RETRY_DELAYS_MS = [150, 450, 1000];
let hlsModulePromise = null;
async function loadHls() {
  if (hlsModulePromise) return hlsModulePromise;
  hlsModulePromise = (async () => {
    let lastError = null;
    for (let attempt = 0; attempt <= HLS_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const mod = await import('hls.js');
        return mod?.default || mod;
      } catch (error) {
        lastError = error;
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (offline || attempt === HLS_RETRY_DELAYS_MS.length) break;
        await new Promise((resolve) => setTimeout(resolve, HLS_RETRY_DELAYS_MS[attempt]));
      }
    }
    hlsModulePromise = null;
    throw lastError;
  })();
  return hlsModulePromise;
}

function isHlsSource(url) {
  if (!url || typeof url !== 'string') return false;
  return /\.m3u8(\?|$)/i.test(url) || url.includes('stream.mux.com/');
}

function isMuxStreamUrl(url) {
  return typeof url === 'string' && url.includes('stream.mux.com/');
}

function parseTargetHeight(quality) {
  if (!quality || quality === 'auto') return -1;
  const lower = String(quality).toLowerCase();
  if (lower.includes('4k') || lower.includes('2160')) return 2160;
  const match = lower.match(/(\d{3,4})p?/);
  return match ? Number(match[1]) : -1;
}

function isConstrainedPlayback() {
  try {
    const caps = getDeviceCapabilities();
    return Boolean(caps.saveData || caps.networkQuality !== 'good' || isLiteModeEnabled());
  } catch {
    return false;
  }
}

function resolveConstrainedAutoCap(levels = []) {
  if (!Array.isArray(levels) || levels.length === 0) return -1;
  try {
    if (!isConstrainedPlayback()) return -1;
    let bestUnder480 = -1;
    let bestUnder480Height = -1;
    let lowestIdx = 0;
    let lowestHeight = Infinity;
    for (const lvl of levels) {
      const h = Number(lvl?.height || 0);
      const idx = typeof lvl?.index === 'number' ? lvl.index : -1;
      if (idx < 0) continue;
      if (h > 0 && h < lowestHeight) {
        lowestHeight = h;
        lowestIdx = idx;
      }
      if (h > 0 && h <= 480 && h > bestUnder480Height) {
        bestUnder480Height = h;
        bestUnder480 = idx;
      }
    }
    return bestUnder480 !== -1 ? bestUnder480 : lowestIdx;
  } catch {
    return -1;
  }
}

export function useHlsVideo({
  videoRef,
  video,
  signedUrlCacheKey,
  autoRefresh = true,
  quality = 'auto',
  enabled = true,
  onError,
} = {}) {
  const hlsRef = useRef(null);
  const refreshAttemptsRef = useRef(0);
  const mediaRecoveryAttemptsRef = useRef(0);
  const qualityRef = useRef(quality);
  qualityRef.current = quality;

  const cacheId = signedUrlCacheKey || video?.canonicalPostId || video?.id || null;
  const muxPlaybackId = video?.muxPlaybackId || null;
  const playbackPolicy = video?.playbackPolicy || (muxPlaybackId ? 'signed' : null);
  const rawFallbackUrl = video?.signedUrl || video?.videoUrl || video?.url || '';

  const [src, setSrc] = useState(() => {
    if (!rawFallbackUrl) return '';
    if (isMuxStreamUrl(rawFallbackUrl) && playbackPolicy === 'signed' && !rawFallbackUrl.includes('token=')) {
      return '';
    }
    return rawFallbackUrl;
  });
  const [thumbnailUrl, setThumbnailUrl] = useState(
    video?.thumbnailUrl || video?.thumbnail || video?.poster || ''
  );
  const [storyboardUrl, setStoryboardUrl] = useState(video?.storyboardUrl || null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [error, setError] = useState(null);
  const [errorCode, setErrorCode] = useState(null);
  const [qualityLevels, setQualityLevels] = useState([]);
  const [currentLevel, setCurrentLevel] = useState(-1);

  const videoId = video?.id || null;
  const canonicalPostId = video?.canonicalPostId || null;
  const videoSignedUrl = video?.signedUrl || '';
  const videoThumbnailUrl = video?.thumbnailUrl || video?.thumbnail || video?.poster || '';
  const videoStoryboardUrl = video?.storyboardUrl || null;
  const hasVideo = Boolean(video);

  const resolvePlaybackSource = useCallback(async ({ forceRefresh = false } = {}) => {
    if (!enabled || !hasVideo) return null;
    setError(null);
    setErrorCode(null);

    if (
      !forceRefresh &&
      videoSignedUrl &&
      (!isMuxStreamUrl(videoSignedUrl) || videoSignedUrl.includes('token=')) &&
      !(isSupabaseStorageUrl(videoSignedUrl) && isSignedUrlExpiringSoon(videoSignedUrl))
    ) {
      setSrc(videoSignedUrl);
      if (videoThumbnailUrl) setThumbnailUrl(videoThumbnailUrl);
      if (videoStoryboardUrl) setStoryboardUrl(videoStoryboardUrl);
      return videoSignedUrl;
    }

    if (!forceRefresh && cacheId) {
      const cached = useVideoStore.getState().getSignedUrl?.(cacheId, SIGNED_URL_CACHE_MAX_AGE_MS);
      if (cached?.url && !(isSupabaseStorageUrl(cached.url) && isSignedUrlExpiringSoon(cached.url))) {
        setSrc(cached.url);
        if (cached.thumbnailUrl) setThumbnailUrl(cached.thumbnailUrl);
        if (cached.storyboardUrl) setStoryboardUrl(cached.storyboardUrl);
        return cached.url;
      }
    }

    if (muxPlaybackId && playbackPolicy === 'public') {
      const publicUrl = (rawFallbackUrl && !isMuxStreamUrl(rawFallbackUrl))
        ? rawFallbackUrl
        : `https://stream.mux.com/${muxPlaybackId}.m3u8`;
      setSrc(publicUrl);
      return publicUrl;
    }

    if (muxPlaybackId && (playbackPolicy === 'signed' || !rawFallbackUrl || isMuxStreamUrl(rawFallbackUrl))) {
      try {
        setIsBuffering(true);
        const signed = await videoService.getMuxPlaybackUrl({
          playbackId: muxPlaybackId,
          postId: canonicalPostId || videoId || null,
          videoId,
        });
        if (signed?.url) {
          if (cacheId) {
            useVideoStore.getState().setSignedUrl?.(cacheId, {
              url: signed.url,
              thumbnailUrl: signed.thumbnailUrl || null,
              storyboardUrl: signed.storyboardUrl || null,
            });
          }
          setSrc(signed.url);
          if (signed.thumbnailUrl) setThumbnailUrl(signed.thumbnailUrl);
          if (signed.storyboardUrl) setStoryboardUrl(signed.storyboardUrl);
          return signed.url;
        }
      } catch (err) {
        if (playbackPolicy === 'public' && muxPlaybackId) {
          const publicUrl = `https://stream.mux.com/${muxPlaybackId}.m3u8`;
          setSrc(publicUrl);
          return publicUrl;
        }
        if (rawFallbackUrl && !isMuxStreamUrl(rawFallbackUrl)) {
          setSrc(rawFallbackUrl);
          return rawFallbackUrl;
        }
        setError(err?.message || 'Unable to load Spark stream');
        setErrorCode(err?.code || null);
        onError?.(err);
        return null;
      } finally {
        setIsBuffering(false);
      }
    }

    if (rawFallbackUrl && !(isMuxStreamUrl(rawFallbackUrl) && playbackPolicy === 'signed' && !rawFallbackUrl.includes('token='))) {
      if (
        String(rawFallbackUrl).startsWith('supabase://') ||
        isSignedUrlExpiringSoon(rawFallbackUrl) ||
        (forceRefresh && isSupabaseStorageUrl(rawFallbackUrl))
      ) {
        const freshUrl = await resolveMediaUrl(rawFallbackUrl, { forceRefresh }).catch(() => null);
        if (freshUrl) {
          setSrc(freshUrl);
          return freshUrl;
        }
      }
      setSrc(rawFallbackUrl);
      return rawFallbackUrl;
    }

    return null;
  }, [
    enabled,
    hasVideo,
    videoId,
    canonicalPostId,
    videoSignedUrl,
    videoThumbnailUrl,
    videoStoryboardUrl,
    cacheId,
    muxPlaybackId,
    playbackPolicy,
    rawFallbackUrl,
    onError,
  ]);

  // Resolve URL whenever the active Spark playback identity changes
  useEffect(() => {
    refreshAttemptsRef.current = 0;
    mediaRecoveryAttemptsRef.current = 0;
    if (!enabled || !hasVideo) {
      setSrc('');
      setQualityLevels([]);
      setCurrentLevel(-1);
      return undefined;
    }

    let cancelled = false;
    (async () => {
      const resolved = await resolvePlaybackSource();
      if (cancelled) return;
      if (resolved) setSrc(resolved);
    })();

    return () => {
      cancelled = true;
    };
  }, [enabled, hasVideo, cacheId, muxPlaybackId, rawFallbackUrl, resolvePlaybackSource]);

  // Attach hls.js or native src to <video>. hls.js is loaded only for an
  // actual HLS source so progressive video never pays its bundle cost.
  useEffect(() => {
    const videoEl = videoRef?.current;
    if (!videoEl || !src || !enabled) return undefined;

    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch (error) { logIgnored('src/hooks/useHlsVideo.js:258')(error);
        // Ignore cleanup failure
      }
      hlsRef.current = null;
    }

    let destroyed = false;
    let hls = null;

    const attachNative = () => {
      if (videoEl.src !== src) videoEl.src = src;
      setQualityLevels([]);
      setCurrentLevel(-1);
    };

    if (isHlsSource(src)) {
      loadHls()
        .then((Hls) => {
          if (destroyed) return;
          if (!Hls.isSupported()) {
            attachNative();
            return;
          }

          const constrainedPlayback = isConstrainedPlayback();
          hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            capLevelToPlayerSize: true,
            backBufferLength: constrainedPlayback ? 8 : 30,
            maxBufferLength: constrainedPlayback ? 8 : 20,
            maxMaxBufferLength: constrainedPlayback ? 16 : 40,
            maxBufferSize: constrainedPlayback ? 20 * 1000 * 1000 : 60 * 1000 * 1000,
            abrBandWidthFactor: constrainedPlayback ? 0.7 : 0.95,
            fragLoadingMaxRetry: constrainedPlayback ? 3 : 6,
            manifestLoadingMaxRetry: constrainedPlayback ? 2 : 4,
          });
          hlsRef.current = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (destroyed || hlsRef.current !== hls) return;
            const levels = Array.isArray(data?.levels)
              ? data.levels.map((lvl, index) => ({
                index,
                height: lvl.height || 0,
                width: lvl.width || 0,
                bitrate: lvl.bitrate || 0,
                label: lvl.height ? `${lvl.height}p` : `Stream ${index + 1}`,
              }))
              : [];
            setQualityLevels(levels);
            mediaRecoveryAttemptsRef.current = 0;
            hls.autoLevelCapping = parseTargetHeight(qualityRef.current) <= 0 ? resolveConstrainedAutoCap(levels) : -1;
            setError(null);
            setErrorCode(null);
          });

          hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
            if (destroyed || hlsRef.current !== hls) return;
            if (typeof data?.level === 'number') {
              setCurrentLevel(data.level);
            }
          });

          hls.on(Hls.Events.ERROR, async (_evt, data) => {
            if (destroyed || hlsRef.current !== hls || !data?.fatal) return;

            const status = data?.response?.code;
            if ((status === 401 || status === 403) && autoRefresh && refreshAttemptsRef.current < 1) {
              refreshAttemptsRef.current += 1;
              const refreshed = await resolvePlaybackSource({ forceRefresh: true });
              if (destroyed || hlsRef.current !== hls) return;
              if (refreshed) {
                hls.loadSource(refreshed);
                hls.startLoad();
                return;
              }
            }

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && refreshAttemptsRef.current < 2) {
              refreshAttemptsRef.current += 1;
              hls.startLoad();
              return;
            }

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttemptsRef.current < 2) {
              mediaRecoveryAttemptsRef.current += 1;
              hls.recoverMediaError();
              return;
            }

            const err = new Error(data?.details || 'Stream playback failed');
            setError(err.message);
            setErrorCode(status ? `http/${status}` : (data?.type || 'playback-error'));
            onError?.(err);
          });

          hls.loadSource(src);
          hls.attachMedia(videoEl);
        })
        .catch((err) => {
          if (destroyed) return;
          const supportsNativeHls = Boolean(
            videoEl.canPlayType?.('application/vnd.apple.mpegurl') ||
            videoEl.canPlayType?.('application/x-mpegURL')
          );
          if (supportsNativeHls) {
            attachNative();
            return;
          }
          setError(err?.message || 'Unable to load HLS player');
          setErrorCode('hls-load-failed');
          onError?.(err);
        });
    } else {
      attachNative();
    }

    return () => {
      destroyed = true;
      if (hls) {
        try {
          hls.destroy();
        } catch (error) { logIgnored('src/hooks/useHlsVideo.js:372')(error);
          // Ignore cleanup error
        }
      }
      if (hlsRef.current === hls) hlsRef.current = null;
      if (!hls) {
        try {
          videoEl.pause?.();
          videoEl.removeAttribute('src');
          videoEl.load?.();
        } catch (error) { logIgnored('src/hooks/useHlsVideo.js:382')(error);
          // Ignore media release error
        }
      }
    };
  }, [src, enabled, autoRefresh, videoRef, resolvePlaybackSource, onError]);

  const setQualityLevel = useCallback((levelIndex) => {
    const hls = hlsRef.current;
    if (hls) {
      hls.currentLevel = levelIndex;
    }
    setCurrentLevel(levelIndex);
  }, []);

  // Sync external store quality preference (e.g. 'auto', '1080p', '720p', '480p')
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || qualityLevels.length === 0) return;
    const targetHeight = parseTargetHeight(quality);
    if (targetHeight <= 0) {
      hls.autoLevelCapping = resolveConstrainedAutoCap(qualityLevels);
      hls.currentLevel = -1;
      return;
    }
    hls.autoLevelCapping = -1;
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (const lvl of qualityLevels) {
      if (!lvl.height) continue;
      const diff = Math.abs(lvl.height - targetHeight);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = lvl.index;
      }
    }
    if (bestIdx !== -1) {
      hls.currentLevel = bestIdx;
    }
  }, [quality, qualityLevels]);

  const refreshPlaybackUrl = useCallback(() => {
    return resolvePlaybackSource({ forceRefresh: true });
  }, [resolvePlaybackSource]);

  return {
    src,
    isHls: isHlsSource(src),
    isBuffering,
    error,
    errorCode,
    qualityLevels,
    currentLevel,
    setQualityLevel,
    thumbnailUrl,
    storyboardUrl,
    refreshPlaybackUrl,
  };
}

export default useHlsVideo;
