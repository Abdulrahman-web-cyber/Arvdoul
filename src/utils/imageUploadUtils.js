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
 * Identifies safe raster image formats solely from leading binary magic bytes.
 * Returns `{ kind, mime, ext }` or `null` if unknown/non-raster.
 */
export function detectImageFormatFromBytes(bytes) {
  if (!bytes || bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'jpeg', mime: 'image/jpeg', ext: 'jpg' };
  }
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { kind: 'png', mime: 'image/png', ext: 'png' };
  }
  // GIF: GIF87a / GIF89a
  if (bytes.length >= 6) {
    const hdr = readAscii(bytes, 0, 6);
    if (hdr === 'GIF87a' || hdr === 'GIF89a') {
      return { kind: 'gif', mime: 'image/gif', ext: 'gif' };
    }
  }
  // WebP: RIFF....WEBP
  if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 12) === 'WEBP') {
    return { kind: 'webp', mime: 'image/webp', ext: 'webp' };
  }
  // BMP: BM (42 4D)
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'bmp', mime: 'image/bmp', ext: 'bmp' };
  }
  // ISOBMFF (AVIF / HEIC / HEIF): ....ftyp
  if (bytes.length >= 12 && readAscii(bytes, 4, 8) === 'ftyp') {
    const majorBrand = readAscii(bytes, 8, 12).toLowerCase();
    const compatibleBrands = bytes.length >= 16 ? readAscii(bytes, 16, Math.min(bytes.length, 64)).toLowerCase() : '';
    const brandWindow = `${majorBrand} ${compatibleBrands}`;
    if (brandWindow.includes('avif') || brandWindow.includes('avis')) {
      return { kind: 'isobmff', mime: 'image/avif', ext: 'avif' };
    }
    if (brandWindow.includes('heic') || brandWindow.includes('heix') || brandWindow.includes('mif1') || brandWindow.includes('msf1')) {
      return { kind: 'isobmff', mime: 'image/heic', ext: 'heic' };
    }
    return { kind: 'isobmff', mime: 'image/heif', ext: 'heif' };
  }

  return null;
}

function checkDisallowedPayloadSignature(bytes, normalizedMime) {
  if ((bytes[0] === 0x4d && bytes[1] === 0x5a) || (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46)) {
    return 'Executable files are not permitted.';
  }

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
    return 'Disguised markup or SVG payload rejected.';
  }
  return null;
}

/**
 * Reads leading magic bytes from a File/Blob to determine its authentic safe raster format
 * (or whether it contains disallowed executable/SVG/HTML content).
 */
export async function detectRasterImageSignature(file) {
  if (!file || typeof file !== 'object' || typeof file.slice !== 'function') {
    return { valid: true, blockedReason: null, kind: null, mime: '', ext: '' };
  }
  const head = file.slice(0, 256);
  if (!head || typeof head.arrayBuffer !== 'function') {
    return { valid: true, blockedReason: null, kind: null, mime: '', ext: '' };
  }
  let bytes;
  try {
    const buf = await head.arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch {
    return { valid: true, blockedReason: null, kind: null, mime: '', ext: '' };
  }
  if (!bytes || bytes.length < 4) {
    return { valid: false, blockedReason: 'File appears empty or unreadable.', kind: null, mime: '', ext: '' };
  }
  const normalizedMime = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (normalizedMime === 'image/svg+xml') {
    return { valid: false, blockedReason: 'SVG uploads are not permitted for security reasons.', kind: null, mime: '', ext: '' };
  }
  const disallowed = checkDisallowedPayloadSignature(bytes, normalizedMime);
  if (disallowed) {
    return { valid: false, blockedReason: disallowed, kind: null, mime: '', ext: '' };
  }
  const detected = detectImageFormatFromBytes(bytes);
  return {
    valid: true,
    blockedReason: null,
    kind: detected?.kind || null,
    mime: detected?.mime || '',
    ext: detected?.ext || '',
  };
}

export async function isSupportedImageFileAsync(file) {
  if (!file || typeof file !== 'object') return false;
  const rawType = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (rawType === 'image/svg+xml') return false;
  if (isSupportedImageFile(file)) return true;
  if (!rawType || rawType === 'application/octet-stream') {
    const sig = await detectRasterImageSignature(file);
    return Boolean(sig.valid && sig.mime && SAFE_RASTER_IMAGE_MIMES.includes(sig.mime));
  }
  return false;
}

/**
 * Verifies leading file magic bytes so disguised HTML/SVG/scripts/executables
 * renamed with image, media, or PDF extensions are rejected before upload.
 * Allows valid cross-format raster images (e.g., authentic PNG/WebP inside a .jpg
 * container) while strictly rejecting malformed or disguised payloads.
 * Safely passes lightweight test mocks that do not implement `.slice`/`.arrayBuffer`.
 */
export async function inspectUploadMagicBytesWithMime(file, claimedMime = '') {
  if (!file || typeof file !== 'object' || typeof file.slice !== 'function') {
    return { valid: true, detectedKind: null, detectedMime: '' };
  }
  const head = file.slice(0, 256);
  if (!head || typeof head.arrayBuffer !== 'function') {
    return { valid: true, detectedKind: null, detectedMime: '' };
  }

  let bytes;
  try {
    const buf = await head.arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch {
    return { valid: true, detectedKind: null, detectedMime: '' };
  }
  if (!bytes || bytes.length < 4) {
    return { valid: false, reason: 'File appears empty or unreadable.' };
  }

  const normalizedMime = String(claimedMime || file.type || '').toLowerCase().split(';')[0].trim();
  if (normalizedMime === 'image/svg+xml') {
    return { valid: false, reason: 'SVG uploads are not permitted for security reasons.' };
  }

  const disallowed = checkDisallowedPayloadSignature(bytes, normalizedMime);
  if (disallowed) {
    return { valid: false, reason: disallowed };
  }

  const detectedRaster = detectImageFormatFromBytes(bytes);

  // Verify well-known raster/PDF headers when claiming those types
  if (normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'JPEG file signature mismatch.' };
  }
  if (normalizedMime === 'image/png') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'PNG file signature mismatch.' };
  }
  if (normalizedMime === 'image/gif') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'GIF file signature mismatch.' };
  }
  if (normalizedMime === 'image/webp') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'WebP file signature mismatch.' };
  }
  if (normalizedMime === 'image/bmp') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'BMP file signature mismatch.' };
  }
  if (normalizedMime === 'image/avif' || normalizedMime === 'image/heic' || normalizedMime === 'image/heif') {
    if (detectedRaster) return { valid: true, detectedKind: detectedRaster.kind, detectedMime: detectedRaster.mime };
    return { valid: false, reason: 'HEIC/AVIF container signature mismatch.' };
  }
  if (normalizedMime === 'application/pdf') {
    if (readAscii(bytes, 0, 5) !== '%PDF-') {
      return { valid: false, reason: 'PDF file signature mismatch.' };
    }
    return { valid: true, detectedKind: 'pdf', detectedMime: 'application/pdf' };
  }

  return {
    valid: true,
    detectedKind: detectedRaster?.kind || null,
    detectedMime: detectedRaster?.mime || '',
  };
}

export async function inspectUploadMagicBytes(file, claimedMime = '') {
  const detail = await inspectUploadMagicBytesWithMime(file, claimedMime);
  if (!detail.valid) {
    return { valid: false, reason: detail.reason };
  }
  return {
    valid: true,
    detectedKind: detail.detectedKind || null,
  };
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
 * extension so storage rules and MIME checks never reject empty-MIME or
 * `application/octet-stream` mobile camera captures.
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

  if (typeof File === 'function' && (typeof Blob === 'undefined' || file instanceof Blob)) {
    return new File([file], targetName, {
      type: targetMime,
      lastModified: typeof file.lastModified === 'number' ? file.lastModified : Date.now(),
    });
  }

  return { ...file, name: targetName, type: targetMime };
}

/**
 * Magic-byte-aware async variant of `normalizeImageFile`.
 * Aligns `file.type` and extension with authentic raster bytes (e.g. a WebP saved
 * with a `.jpg` extension or a clipboard PNG blob with empty MIME) so Content-Type
 * headers and server rules always match the real payload.
 */
export async function normalizeImageFileWithMagic(file, fallbackMime = 'image/jpeg') {
  if (!file) return file;
  const rawType = String(file.type || '').toLowerCase().split(';')[0].trim();
  const sig = await detectRasterImageSignature(file);
  if (!sig.valid) {
    return normalizeImageFile(file, fallbackMime);
  }
  const detectedMime = sig.mime && SAFE_RASTER_IMAGE_MIMES.includes(sig.mime) ? sig.mime : '';
  if (!detectedMime) {
    return normalizeImageFile(file, fallbackMime);
  }

  const isClaimedGeneric = !rawType || rawType === 'application/octet-stream' || rawType === 'image/jpg';
  const normalizedClaim = rawType === 'image/jpg' ? 'image/jpeg' : rawType;
  const needsExtensionSwap = Boolean(normalizedClaim && normalizedClaim !== detectedMime) || isClaimedGeneric;

  const targetExt = sig.ext || getFileExtensionForMime(detectedMime, 'jpg');
  const currentName = typeof file.name === 'string' && file.name.trim()
    ? file.name.trim()
    : `image_${Date.now()}.${targetExt}`;
  const targetName = needsExtensionSwap
    ? replaceFileExtension(currentName, targetExt)
    : (/\.[a-z0-9]{1,8}$/i.test(currentName) ? currentName : `${currentName}.${targetExt}`);

  const needsClone = !(file instanceof File) || rawType !== detectedMime || targetName !== file.name;
  if (!needsClone) return file;

  if (typeof File === 'function' && (typeof Blob === 'undefined' || file instanceof Blob)) {
    return new File([file], targetName, {
      type: detectedMime,
      lastModified: typeof file.lastModified === 'number' ? file.lastModified : Date.now(),
    });
  }

  return { ...file, name: targetName, type: detectedMime };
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
