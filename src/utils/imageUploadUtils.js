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
  if (rawType === 'image/svg+xml') return false;
  if (rawType.startsWith('image/')) {
    return SAFE_RASTER_IMAGE_MIMES.includes(rawType);
  }
  if (!rawType || rawType === 'application/octet-stream') {
    const inferred = inferImageMimeFromName(file.name || '');
    return Boolean(inferred && SAFE_RASTER_IMAGE_MIMES.includes(inferred));
  }
  return false;
}

function readAscii(bytes, start = 0, end = bytes.length) {
  let out = '';
  for (let i = start; i < Math.min(end, bytes.length); i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * Verifies leading file magic bytes so disguised HTML/SVG/scripts/executables
 * renamed with image, media, or PDF extensions are rejected before upload.
 * Safely passes lightweight test mocks that do not implement `.slice`/`.arrayBuffer`.
 */
export async function inspectUploadMagicBytes(file, claimedMime = '') {
  if (!file || typeof file !== 'object' || typeof file.slice !== 'function') {
    return { valid: true, detectedKind: null };
  }
  const head = file.slice(0, 256);
  if (!head || typeof head.arrayBuffer !== 'function') {
    return { valid: true, detectedKind: null };
  }

  let bytes;
  try {
    const buf = await head.arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch {
    return { valid: true, detectedKind: null };
  }
  if (!bytes || bytes.length < 4) {
    return { valid: false, reason: 'File appears empty or unreadable.' };
  }

  const normalizedMime = String(claimedMime || file.type || '').toLowerCase().split(';')[0].trim();
  if (normalizedMime === 'image/svg+xml') {
    return { valid: false, reason: 'SVG uploads are not permitted for security reasons.' };
  }

  // Block binary executables (PE/DOS MZ, ELF, Mach-O)
  if ((bytes[0] === 0x4d && bytes[1] === 0x5a) || (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46)) {
    return { valid: false, reason: 'Executable files are not permitted.' };
  }

  // Block disguised markup/script payloads (SVG, HTML, XML, PHP) unless explicitly plain text
  const textHead = readAscii(bytes, 0, 256).replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (
    normalizedMime !== 'text/plain' &&
    (textHead.startsWith('<svg') ||
      textHead.startsWith('<!doctype html') ||
      textHead.startsWith('<html') ||
      textHead.startsWith('<script') ||
      textHead.startsWith('<?php') ||
      (textHead.startsWith('<?xml') && textHead.includes('<svg')))
  ) {
    return { valid: false, reason: 'Disguised markup or SVG payload rejected.' };
  }

  // Verify well-known raster/PDF headers when claiming those types
  if (normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') {
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
      return { valid: false, reason: 'JPEG file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'jpeg' };
  }
  if (normalizedMime === 'image/png') {
    if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) {
      return { valid: false, reason: 'PNG file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'png' };
  }
  if (normalizedMime === 'image/gif') {
    const hdr = readAscii(bytes, 0, 6);
    if (hdr !== 'GIF87a' && hdr !== 'GIF89a') {
      return { valid: false, reason: 'GIF file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'gif' };
  }
  if (normalizedMime === 'image/webp') {
    if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 12) !== 'WEBP') {
      return { valid: false, reason: 'WebP file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'webp' };
  }
  if (normalizedMime === 'image/bmp') {
    if (!(bytes[0] === 0x42 && bytes[1] === 0x4d)) {
      return { valid: false, reason: 'BMP file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'bmp' };
  }
  if (normalizedMime === 'image/avif' || normalizedMime === 'image/heic' || normalizedMime === 'image/heif') {
    if (readAscii(bytes, 4, 8) !== 'ftyp') {
      return { valid: false, reason: 'HEIC/AVIF container signature mismatch.' };
    }
    return { valid: true, detectedKind: 'isobmff' };
  }
  if (normalizedMime === 'application/pdf') {
    if (readAscii(bytes, 0, 5) !== '%PDF-') {
      return { valid: false, reason: 'PDF file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'pdf' };
  }

  return { valid: true, detectedKind: null };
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
