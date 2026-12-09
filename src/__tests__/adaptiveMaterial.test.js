import { resolveMaterialTier } from '../hooks/useAdaptiveMaterial.js';

describe('resolveMaterialTier', () => {
  test('uses liquid glass on capable devices', () => {
    expect(resolveMaterialTier({ isLiteMode: false, enableBackdropBlur: true, reducedTransparency: false })).toBe('liquid');
  });

  test('drops to frosted when blur is unavailable or lite mode is on', () => {
    expect(resolveMaterialTier({ isLiteMode: true, enableBackdropBlur: true, reducedTransparency: false })).toBe('frosted');
    expect(resolveMaterialTier({ isLiteMode: false, enableBackdropBlur: false, reducedTransparency: false })).toBe('frosted');
  });

  test('uses an opaque fallback for reduced transparency', () => {
    expect(resolveMaterialTier({ isLiteMode: false, enableBackdropBlur: true, reducedTransparency: true })).toBe('solid');
  });
});
