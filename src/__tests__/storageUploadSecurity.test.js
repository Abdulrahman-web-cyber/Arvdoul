// src/__tests__/storageUploadSecurity.test.js
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  isSupportedImageFile,
  isSupportedImageFileAsync,
  inspectUploadMagicBytes,
  detectRasterImageSignature,
  normalizeImageFileWithMagic,
} from '../utils/imageUploadUtils.js';
import storageService from '../services/storageService.js';

function makeMockSlicedFile(bytes, { name = 'test.bin', type = 'application/octet-stream' } = {}) {
  const uint8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    name,
    type,
    size: uint8.length,
    slice(start = 0, end = uint8.length) {
      const sliced = uint8.slice(start, end);
      return {
        arrayBuffer: async () => sliced.buffer.slice(sliced.byteOffset, sliced.byteOffset + sliced.byteLength),
      };
    },
  };
}

function asciiBytes(str) {
  return Uint8Array.from(Array.from(str).map((c) => c.charCodeAt(0)));
}

describe('Storage & Upload Hardening (SVG exclusion + magic-byte checks)', () => {
  test('client image validator and malware scanner block image/svg+xml and .svg files', async () => {
    expect(isSupportedImageFile({ name: 'icon.svg', type: 'image/svg+xml' })).toBe(false);
    expect(isSupportedImageFile({ name: 'icon.svg', type: '' })).toBe(false);
    expect(isSupportedImageFile({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(true);
    expect(isSupportedImageFile({ name: 'avatar.webp', type: 'image/webp' })).toBe(true);

    const security = storageService.getSecurityService();
    const svgScan = security.scanForMalware('vector.svg', 'image/svg+xml');
    expect(svgScan.clean).toBe(false);

    const svgByExt = security.scanForMalware('vector.SVG', 'image/png');
    expect(svgByExt.clean).toBe(false);

    const svgNoMime = security.scanForMalware('vector.svg', '');
    expect(svgNoMime.clean).toBe(false);
  });

  test('inspectUploadMagicBytes blocks disguised SVG, HTML, PHP, and binary executables', async () => {
    const svgAsJpg = makeMockSlicedFile(asciiBytes('<svg onload="alert(1)"></svg>'), {
      name: 'avatar.jpg',
      type: 'image/jpeg',
    });
    expect((await inspectUploadMagicBytes(svgAsJpg, 'image/jpeg')).valid).toBe(false);

    const htmlAsPng = makeMockSlicedFile(asciiBytes('<!DOCTYPE html><html><script>evil()</script></html>'), {
      name: 'banner.png',
      type: 'image/png',
    });
    expect((await inspectUploadMagicBytes(htmlAsPng, 'image/png')).valid).toBe(false);

    const peAsPng = makeMockSlicedFile([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00], {
      name: 'photo.png',
      type: 'image/png',
    });
    expect((await inspectUploadMagicBytes(peAsPng, 'image/png')).valid).toBe(false);

    const elfAsPdf = makeMockSlicedFile([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01], {
      name: 'doc.pdf',
      type: 'application/pdf',
    });
    expect((await inspectUploadMagicBytes(elfAsPdf, 'application/pdf')).valid).toBe(false);
  });

  test('inspectUploadMagicBytes accepts authentic JPEG, PNG, GIF, WebP, and PDF headers', async () => {
    const validJpg = makeMockSlicedFile([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], {
      name: 'photo.jpg',
      type: 'image/jpeg',
    });
    expect(await inspectUploadMagicBytes(validJpg, 'image/jpeg')).toEqual({
      valid: true,
      detectedKind: 'jpeg',
    });

    const validPng = makeMockSlicedFile([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], {
      name: 'photo.png',
      type: 'image/png',
    });
    expect(await inspectUploadMagicBytes(validPng, 'image/png')).toEqual({
      valid: true,
      detectedKind: 'png',
    });

    const webpBytes = new Uint8Array(12);
    webpBytes.set(asciiBytes('RIFF'), 0);
    webpBytes.set([0x12, 0x34, 0x00, 0x00], 4);
    webpBytes.set(asciiBytes('WEBP'), 8);
    expect(await inspectUploadMagicBytes(makeMockSlicedFile(webpBytes, { type: 'image/webp' }), 'image/webp')).toEqual({
      valid: true,
      detectedKind: 'webp',
    });

    const validPdf = makeMockSlicedFile(asciiBytes('%PDF-1.7\n1 0 obj'), {
      name: 'terms.pdf',
      type: 'application/pdf',
    });
    expect(await inspectUploadMagicBytes(validPdf, 'application/pdf')).toEqual({
      valid: true,
      detectedKind: 'pdf',
    });
  });

  test('accepts safe cross-format raster images and normalizes empty-MIME blobs to authentic MIME/extension', async () => {
    const webpBytes = new Uint8Array(12);
    webpBytes.set(asciiBytes('RIFF'), 0);
    webpBytes.set([0x24, 0x00, 0x00, 0x00], 4);
    webpBytes.set(asciiBytes('WEBP'), 8);

    // Authentic WebP bytes inside a .jpg container (common social media download)
    const webpAsJpg = makeMockSlicedFile(webpBytes, {
      name: 'downloaded.jpg',
      type: 'image/jpeg',
    });
    expect(await inspectUploadMagicBytes(webpAsJpg, 'image/jpeg')).toEqual({
      valid: true,
      detectedKind: 'webp',
    });

    const normalizedWebp = await normalizeImageFileWithMagic(webpAsJpg);
    expect(normalizedWebp.type).toBe('image/webp');
    expect(normalizedWebp.name).toBe('downloaded.webp');

    // Empty-MIME extensionless camera/clipboard PNG blob
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const namelessPngBlob = makeMockSlicedFile(pngBytes, {
      name: 'blob',
      type: '',
    });
    expect(await isSupportedImageFileAsync(namelessPngBlob)).toBe(true);
    const sig = await detectRasterImageSignature(namelessPngBlob);
    expect(sig).toMatchObject({ valid: true, kind: 'png', mime: 'image/png', ext: 'png' });

    const normalizedPng = await normalizeImageFileWithMagic(namelessPngBlob);
    expect(normalizedPng.type).toBe('image/png');
    expect(normalizedPng.name).toBe('blob.png');

    // Disguised SVG/HTML in empty-MIME blob remains blocked
    const disguisedSvg = makeMockSlicedFile(asciiBytes('<svg onload="alert(1)">'), {
      name: 'blob',
      type: '',
    });
    expect(await isSupportedImageFileAsync(disguisedSvg)).toBe(false);
  });

  test('storage.rules blocks image/svg+xml uploads', () => {
    const storageRules = readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8');
    expect(storageRules).toContain('image/svg');
  });
});
