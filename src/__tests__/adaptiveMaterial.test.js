import { jest } from '@jest/globals';
import { act, cleanup, renderHook } from '@testing-library/react';
import { resolveMaterialTier, useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { setLiteModePreference } from '../utils/deviceCapabilities.js';

afterEach(() => {
  cleanup();
  setLiteModePreference(null);
});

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
describe('useAdaptiveMaterial shared subscription', () => {
  test('all consumers update from one Lite Mode listener', () => {
    setLiteModePreference(false);
    const addListener = jest.spyOn(window, 'addEventListener');
    const first = renderHook(() => useAdaptiveMaterial());
    const second = renderHook(() => useAdaptiveMaterial());
    const liteListenerRegistrations = addListener.mock.calls.filter(([name]) => name === 'arvdoul-litemode-change');
    expect(liteListenerRegistrations).toHaveLength(1);
    expect(first.result.current.isLiteMode).toBe(false);
    expect(second.result.current.isLiteMode).toBe(false);

    act(() => setLiteModePreference(true));

    expect(first.result.current.isLiteMode).toBe(true);
    expect(second.result.current.isLiteMode).toBe(true);
    expect(first.result.current.tier).toBe('frosted');
    addListener.mockRestore();
  });
});
