// OpenStreetMap Nominatim client.
//
// Nominatim's usage policy asks for at most one request per second and an
// identifiable application. A browser cannot set `User-Agent`, so this module
// serialises requests globally and keeps the caller's query/coordinates out of
// the referrer. It is a rate-limited disclosure, not an anonymity proxy: the
// request still comes from the viewer's browser, which is why the UI shows a
// provider notice next to every search field.

import { logIgnored } from './logIgnored.js';

const SEARCH_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const REVERSE_ENDPOINT = 'https://nominatim.openstreetmap.org/reverse';

export const NOMINATIM_MIN_INTERVAL_MS = 1100;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 60;

const cache = new Map();
let lastRequestStartedAt = null;
let queue = Promise.resolve();

function abortError() {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function reserve(signal) {
  const slot = queue.then(async () => {
    const waitMs = lastRequestStartedAt === null
      ? 0
      : Math.max(0, lastRequestStartedAt + NOMINATIM_MIN_INTERVAL_MS - Date.now());
    if (waitMs > 0) await wait(waitMs, signal);
    lastRequestStartedAt = Date.now();
  });
  queue = slot.catch(() => {
    logIgnored('src/utils/nominatimClient.js:reserve');
  });
  return slot;
}

function cacheGet(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.value;
}

function cacheSet(key, value) {
  if (cache.size >= CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, { value, at: Date.now() });
}

async function fetchJson(url, signal) {
  if (typeof fetch !== 'function') {
    throw new Error('Location service unavailable');
  }
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'Accept-Language': 'en' },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  });
  if (!response.ok) {
    throw new Error(
      response.status === 429
        ? 'Location search rate-limited. Please wait a moment.'
        : `Location service returned ${response.status}`
    );
  }
  const data = await response.json();
  if (data?.error) throw new Error(data.error);
  return data;
}

export async function searchLocations(query, { limit = 5, signal, force = false } = {}) {
  if (signal?.aborted) throw abortError();
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (trimmed.length < 2) return [];

  const boundedLimit = Math.min(10, Math.max(1, Number(limit) || 5));
  const key = `${trimmed.toLowerCase()}::${boundedLimit}`;
  if (!force) {
    const cached = cacheGet(key);
    if (cached) return cached;
  }

  await reserve(signal);
  const params = new URLSearchParams({
    q: trimmed,
    format: 'json',
    addressdetails: '1',
    limit: String(boundedLimit),
  });
  const data = await fetchJson(`${SEARCH_ENDPOINT}?${params}`, signal);
  const mapped = (Array.isArray(data) ? data : [])
    .map((item) => ({
      displayName: item?.display_name || '',
      lat: Number(item?.lat),
      lon: Number(item?.lon),
    }))
    .filter((item) => item.displayName && Number.isFinite(item.lat) && Number.isFinite(item.lon));

  cacheSet(key, mapped);
  return mapped;
}

export async function reverseGeocode(lat, lon, { signal } = {}) {
  if (signal?.aborted) throw abortError();
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error('Invalid coordinates');
  }

  const key = `reverse:${latitude.toFixed(3)},${longitude.toFixed(3)}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  await reserve(signal);
  const params = new URLSearchParams({
    format: 'json',
    lat: String(latitude),
    lon: String(longitude),
    zoom: '10',
  });
  const data = await fetchJson(`${REVERSE_ENDPOINT}?${params}`, signal);
  const address = data?.address || {};
  const city = address.city || address.town || address.village || address.municipality
    || address.state_district || address.county || '';
  const state = address.state || address.region || '';
  const country = address.country || '';
  const result = {
    city,
    state,
    country,
    displayName: data?.display_name
      || [city, state && state.toLowerCase() !== city.toLowerCase() ? state : '', country]
        .filter(Boolean)
        .join(', '),
  };
  cacheSet(key, result);
  return result;
}

/** Test seam: reset the module-level queue and cache between cases. */
export function _resetNominatimClientForTests() {
  cache.clear();
  lastRequestStartedAt = null;
  queue = Promise.resolve();
}
