import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  NOMINATIM_MIN_INTERVAL_MS,
  _resetNominatimClientForTests,
  reverseGeocode,
  searchLocations,
} from '../utils/nominatimClient.js';

const searchResult = {
  ok: true,
  json: async () => [{ display_name: 'Lagos, Nigeria', lat: '6.45', lon: '3.39' }],
};

const originalFetch = globalThis.fetch;

describe('nominatimClient', () => {
  beforeEach(() => {
    _resetNominatimClientForTests();
    jest.useFakeTimers();
    globalThis.fetch = jest.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
    _resetNominatimClientForTests();
  });

  it('serialises searches to at most one request per second', async () => {
    globalThis.fetch.mockResolvedValue(searchResult);

    const first = searchLocations('lagos', { force: true });
    const second = searchLocations('abuja', { force: true });

    await jest.advanceTimersByTimeAsync(0);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(NOMINATIM_MIN_INTERVAL_MS);
    const [a, b] = await Promise.all([first, second]);

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(a[0]).toEqual({ displayName: 'Lagos, Nigeria', lat: 6.45, lon: 3.39 });
    expect(b[0]).toEqual({ displayName: 'Lagos, Nigeria', lat: 6.45, lon: 3.39 });
  });

  it('caches a search and does not send the same query twice', async () => {
    globalThis.fetch.mockResolvedValue(searchResult);

    const first = await searchLocations('Lagos', { force: true });
    const second = await searchLocations('lagos');

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(globalThis.fetch.mock.calls[0][0]).not.toContain('lagos@');
    expect(globalThis.fetch.mock.calls[0][1].referrerPolicy).toBe('no-referrer');
    expect(globalThis.fetch.mock.calls[0][1].credentials).toBe('omit');
  });

  it('returns no suggestions for a query shorter than two characters', async () => {
    await expect(searchLocations('a')).resolves.toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('maps a reverse geocode address and rejects invalid coordinates', async () => {
    globalThis.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        display_name: 'Ikeja, Lagos, Nigeria',
        address: { city: 'Ikeja', state: 'Lagos', country: 'Nigeria' },
      }),
    });

    await expect(reverseGeocode(6.6, 3.35)).resolves.toEqual({
      city: 'Ikeja',
      state: 'Lagos',
      country: 'Nigeria',
      displayName: 'Ikeja, Lagos, Nigeria',
    });
    await expect(reverseGeocode(120, 0)).rejects.toThrow('Invalid coordinates');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not return cached data for an already-aborted caller', async () => {
    globalThis.fetch.mockResolvedValue(searchResult);
    await searchLocations('Lagos', { force: true });
    const controller = new AbortController();
    controller.abort();
    await expect(searchLocations('Lagos', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('surfaces a provider rate limit instead of pretending the search was empty', async () => {
    globalThis.fetch.mockResolvedValue({ ok: false, status: 429 });

    await expect(searchLocations('lagos', { force: true })).rejects.toThrow('rate-limited');
  });
});
