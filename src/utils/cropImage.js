// src/utils/cropImage.js
//
// Aspect-preserving canvas crop utility with decode timeout and byte-budget step-down
// so avatars and cropped uploads reliably meet Firebase Storage size constraints.

export const createImage = (url, timeoutMs = 8000) => {
  const trimmed = String(url || '').trim();
  const isHttp = /^https?:/i.test(trimmed);

  const loadSingle = (src, useCrossOrigin) =>
    new Promise((resolve, reject) => {
      const image = new Image();
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Image load timed out'));
        }
      }, timeoutMs);

      image.addEventListener('load', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!image.naturalWidth && !image.width) {
          reject(new Error('Image has zero dimensions'));
          return;
        }
        resolve(image);
      });

      image.addEventListener('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error || new Error('Failed to load image'));
      });

      if (useCrossOrigin) {
        image.setAttribute('crossOrigin', 'anonymous');
      }
      image.src = src;
    });

  return loadSingle(trimmed, isHttp).catch(async (err) => {
    if (!isHttp) throw err;
    const res = await fetch(trimmed, { mode: 'cors', cache: 'reload' });
    if (!res.ok) throw err;
    const blob = await res.blob();
    const fallbackUrl = URL.createObjectURL(blob);
    const loaded = await loadSingle(fallbackUrl, false);
    loaded._arvdoulFallbackUrl = fallbackUrl;
    return loaded;
  });
};

function getRadianAngle(degreeValue) {
  return (degreeValue * Math.PI) / 180;
}

/**
 * Generates an aspect-preserving cropped image Blob, stepping down quality/scale
 * if needed to stay under `maxBytes` (default 1.8 MB for avatar Storage rules).
 */
export async function getCroppedImg(
  imageSrc,
  pixelCrop,
  rotation = 0,
  maxSize = 1024,
  quality = 0.9,
  maxBytes = 1.8 * 1024 * 1024
) {
  const image = await createImage(imageSrc);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    if (image?._arvdoulFallbackUrl) {
      URL.revokeObjectURL(image._arvdoulFallbackUrl);
    }
    throw new Error('Canvas 2D context not available');
  }

  const rotRad = getRadianAngle(rotation);
  const imgW = image.naturalWidth || image.width;
  const imgH = image.naturalHeight || image.height;
  const bBoxWidth = Math.abs(Math.cos(rotRad) * imgW) + Math.abs(Math.sin(rotRad) * imgH);
  const bBoxHeight = Math.abs(Math.sin(rotRad) * imgW) + Math.abs(Math.cos(rotRad) * imgH);

  canvas.width = Math.max(1, Math.round(bBoxWidth));
  canvas.height = Math.max(1, Math.round(bBoxHeight));

  try {
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(rotRad);
    ctx.translate(-imgW / 2, -imgH / 2);
    ctx.drawImage(image, 0, 0);
  } finally {
    if (image?._arvdoulFallbackUrl) {
      URL.revokeObjectURL(image._arvdoulFallbackUrl);
    }
  }

  const safeCropX = Math.max(0, Math.round(pixelCrop?.x || 0));
  const safeCropY = Math.max(0, Math.round(pixelCrop?.y || 0));
  const cropW = Math.max(1, Math.min(canvas.width - safeCropX, Math.round(pixelCrop?.width || imgW)));
  const cropH = Math.max(1, Math.min(canvas.height - safeCropY, Math.round(pixelCrop?.height || imgH)));

  const data = ctx.getImageData(safeCropX, safeCropY, cropW, cropH);

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = cropW;
  srcCanvas.height = cropH;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw new Error('Source crop canvas context unavailable');
  srcCtx.putImageData(data, 0, 0);

  const encodeScaled = (scaleFactor, q) =>
    new Promise((resolve, reject) => {
      const targetWidth = Math.max(1, Math.round(cropW * scaleFactor));
      const targetHeight = Math.max(1, Math.round(cropH * scaleFactor));
      const outCanvas = document.createElement('canvas');
      outCanvas.width = targetWidth;
      outCanvas.height = targetHeight;
      const outCtx = outCanvas.getContext('2d');
      if (!outCtx) {
        reject(new Error('Output canvas context unavailable'));
        return;
      }
      outCtx.imageSmoothingEnabled = true;
      outCtx.imageSmoothingQuality = 'high';
      outCtx.fillStyle = '#FFFFFF';
      outCtx.fillRect(0, 0, targetWidth, targetHeight);
      outCtx.drawImage(srcCanvas, 0, 0, cropW, cropH, 0, 0, targetWidth, targetHeight);
      outCanvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Canvas is empty'));
            return;
          }
          resolve(blob);
        },
        'image/jpeg',
        q
      );
    });

  // Preserve crop aspect ratio strictly using unified scale factor
  let scale = Math.min(1, maxSize / Math.max(cropW, cropH));
  let currentQuality = Math.min(0.95, Math.max(0.5, Number(quality) || 0.9));
  let blob = await encodeScaled(scale, currentQuality);

  let attempts = 0;
  while (maxBytes > 0 && blob.size > maxBytes && attempts < 5) {
    attempts += 1;
    currentQuality = Math.max(0.5, currentQuality - 0.12);
    if (attempts >= 2) {
      scale = scale * 0.78;
    }
    blob = await encodeScaled(scale, currentQuality);
  }

  return blob;
}
