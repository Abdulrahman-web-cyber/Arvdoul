// src/utils/mediaDownload.js
// Unified media download helper for saving videos, audio, and images to device storage.

export function sanitizeDownloadFilename(rawName, defaultExt = 'mp4') {
  const base = String(rawName || 'arvdoul-media')
    .trim()
    .replace(/\.[^/.]+$/, '')
    .replace(/[^\w-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80) || 'arvdoul_media';
  const ext = String(defaultExt || 'mp4').replace(/^\./, '').replace(/[^\w]/g, '') || 'mp4';
  return `${base}.${ext}`;
}

export function isHlsPlaylistUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /\.m3u8(\?|#|$)/i.test(url.trim());
}

function triggerAnchorDownload(href, filename) {
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Downloads a media URL to the user's device storage.
 * Fetches as a Blob so cross-origin storage/CDN URLs respect the `download` filename
 * and save straight to the device Downloads directory rather than navigating in-tab.
 */
export async function downloadMediaFile(url, filename = 'arvdoul_media.mp4', { maxSizeMB = 250 } = {}) {
  if (!url || typeof url !== 'string') {
    throw new Error('Download URL unavailable');
  }
  const cleanUrl = url.trim();
  if (isHlsPlaylistUrl(cleanUrl)) {
    throw new Error('This video stream is still preparing a downloadable MP4 file');
  }

  const inferredExt = filename.includes('.') ? filename.split('.').pop() : 'mp4';
  const safeName = sanitizeDownloadFilename(filename, inferredExt);

  try {
    const response = await fetch(cleanUrl, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) {
      throw new Error(`Download failed (${response.status})`);
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('mpegurl') || contentType.includes('text/html')) {
      throw new Error('Downloadable media file is not available yet');
    }

    const blob = await response.blob();
    if (!blob || blob.size === 0) {
      throw new Error('Downloaded file is empty');
    }
    if (blob.size > maxSizeMB * 1024 * 1024) {
      throw new Error(`File too large (>${maxSizeMB}MB)`);
    }

    const blobUrl = URL.createObjectURL(blob);
    triggerAnchorDownload(blobUrl, safeName);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    return { success: true, method: 'blob', bytes: blob.size, filename: safeName };
  } catch (err) {
    // Only fall back to native browser download attribute on network/CORS TypeError
    // so HTTP errors (403/404) and size/HLS rejections surface cleanly.
    const isNetworkOrCors = err instanceof TypeError;
    if (isNetworkOrCors && /^https?:\/\//i.test(cleanUrl) && !isHlsPlaylistUrl(cleanUrl)) {
      triggerAnchorDownload(cleanUrl, safeName);
      return { success: true, method: 'anchor', bytes: null, filename: safeName };
    }
    throw err;
  }
}

export default downloadMediaFile;
