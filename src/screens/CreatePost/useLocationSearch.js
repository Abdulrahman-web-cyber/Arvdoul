// src/screens/CreatePost/useLocationSearch.js
import { logger as __log } from '../../utils/Logger.js';
import { useCallback, useEffect, useRef, useState } from 'react';

const LOCATION_CACHE = new Map();
const LOCATION_CACHE_TTL_MS = 10 * 60 * 1000;
const LOCATION_CACHE_MAX = 60;

export function useLocationSearch(query, { debounceMs = 350, limit = 5, enabled = true } = {}) {
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef(null);
  const timerRef = useRef(null);

  const retry = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    clearTimeout(timerRef.current);
    abortRef.current?.abort();

    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!enabled || trimmed.length < 2) {
      setSuggestions([]);
      setLoading(false);
      setError(null);
      return;
    }

    const cacheKey = `${trimmed.toLowerCase()}::${limit}`;
    const cached = LOCATION_CACHE.get(cacheKey);
    if (cached && Date.now() - cached.at < LOCATION_CACHE_TTL_MS && reloadTick === 0) {
      setSuggestions(cached.items);
      setLoading(false);
      setError(null);
      setOpen(true);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    let cancelled = false;
    let timedOut = false;
    setLoading(true);
    setError(null);

    timerRef.current = setTimeout(async () => {
      const timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 7000);
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(trimmed)}&format=json&addressdetails=1&limit=${limit}`,
          {
            headers: {
              Accept: 'application/json',
              'Accept-Language': 'en',
            },
            signal: controller.signal,
          }
        );
        if (!res.ok) {
          throw new Error(
            res.status === 429
              ? 'Location search rate-limited. Please wait a moment.'
              : `Location service returned ${res.status}`
          );
        }
        const data = await res.json();
        if (!controller.signal.aborted) {
          const mapped = (Array.isArray(data) ? data : []).map((d) => ({
            displayName: d.display_name,
            lat: parseFloat(d.lat),
            lon: parseFloat(d.lon),
          }));
          if (LOCATION_CACHE.size >= LOCATION_CACHE_MAX) {
            const oldestKey = LOCATION_CACHE.keys().next().value;
            if (oldestKey) LOCATION_CACHE.delete(oldestKey);
          }
          LOCATION_CACHE.set(cacheKey, { items: mapped, at: Date.now() });
          setSuggestions(mapped);
          setOpen(true);
        }
      } catch (err) {
        if (cancelled) return;
        if (err?.name === 'AbortError') {
          setSuggestions([]);
          setError(timedOut ? 'Location lookup timed out' : null);
          return;
        }
        __log.warn('[useLocationSearch] Lookup failed:', err?.message);
        setSuggestions([]);
        setError(err?.message || 'Location lookup unavailable');
      } finally {
        clearTimeout(timeoutId);
        if (!cancelled) setLoading(false);
      }
    }, debounceMs);

    return () => {
      cancelled = true;
      clearTimeout(timerRef.current);
      controller.abort();
    };
  }, [query, debounceMs, limit, enabled, reloadTick]);

  return { suggestions, loading, error, open, setOpen, retry };
}

