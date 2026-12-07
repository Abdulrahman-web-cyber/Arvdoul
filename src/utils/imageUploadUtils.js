// src/utils/imageUploadUtils.js
//
// Shared MIME inference, image normalization, and URL extraction utilities
// for reliable cross-device image uploads aligned with Firebase Storage rules.

export const EXTENSION_TO_MIME = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
});

export const MIME_TO_EXTENSION = Object.freeze({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
});

export const SAFE_RASTER_IMAGE_MIMES = Object.freeze([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/bmp',
]);

export function inferImageMimeFromName(fileName = '') {
  const clean = String(fileName || '').trim().toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx === -1 || dotIdx === clean.length - 1) return '';
  const ext = clean.slice(dotIdx + 1);
  return EXTENSION_TO_MIME[ext] || '';
}

export function getFileExtensionForMime(mime = '', fallback = 'jpg') {
  const clean = String(mime || '').toLowerCase().split(';')[0].trim();
  return MIME_TO_EXTENSION[clean] || fallback;
}

export function isSupportedImageFile(file) {
  if (!file || typeof file !== 'object') return false;
  const rawType = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (rawType.startsWith('image/')) {
    return rawType === 'image/svg+xml' || SAFE_RASTER_IMAGE_MIMES.includes(rawType) || rawType.startsWith('image/');
  }
  if (!rawType || rawType === 'application/octet-stream') {
    const inferred = inferImageMimeFromName(file.name || '');
    return Boolean(inferred && inferred.startsWith('image/'));
  }
  return false;
}

export function replaceFileExtension(fileName = 'image', nextExt = 'jpg') {
  const clean = String(fileName || 'image').trim() || 'image';
  const safeExt = String(nextExt || 'jpg').replace(/^\./, '').toLowerCase() || 'jpg';
  if (/\.[a-z0-9]{1,8}$/i.test(clean)) {
    return clean.replace(/\.[a-z0-9]{1,8}$/i, `.${safeExt}`);
  }
  return `${clean}.${safeExt}`;
}

/**
 * Ensures an image File/Blob carries a concrete `image/*` MIME type and a matching
 * extension so Firebase Storage rules (`contentType.matches('image/.*')`) never
 * reject empty-MIME or `application/octet-stream` mobile camera captures.
 */
export function normalizeImageFile(file, fallbackMime = 'image/jpeg') {
  if (!file) return file;
  const rawType = String(file.type || '').toLowerCase().split(';')[0].trim();
  const inferred = inferImageMimeFromName(file.name || '');
  let targetMime = rawType;

  if (!targetMime || targetMime === 'application/octet-stream') {
    targetMime = inferred || fallbackMime;
  } else if (targetMime === 'image/jpg') {
    targetMime = 'image/jpeg';
  }

  const targetExt = getFileExtensionForMime(targetMime, 'jpg');
  const currentName = typeof file.name === 'string' && file.name.trim()
    ? file.name.trim()
    : `image_${Date.now()}.${targetExt}`;
  const hasExtension = /\.[a-z0-9]{1,8}$/i.test(currentName);
  const targetName = hasExtension ? currentName : `${currentName}.${targetExt}`;

  const needsClone = !(file instanceof File) || rawType !== targetMime || targetName !== file.name;
  if (!needsClone) return file;

  return new File([file], targetName, {
    type: targetMime,
    lastModified: typeof file.lastModified === 'number' ? file.lastModified : Date.now(),
  });
}

/**
 * Extracts a download URL string from `storageService.uploadFile` / `uploadFileWithProgress`
 * return objects or direct URL strings.
 */
export function extractUploadedUrl(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    return (
      (typeof result.downloadURL === 'string' && result.downloadURL) ||
      (typeof result.url === 'string' && result.url) ||
      (typeof result.photoURL === 'string' && result.photoURL) ||
      ''
    );
  }
  return '';
}
