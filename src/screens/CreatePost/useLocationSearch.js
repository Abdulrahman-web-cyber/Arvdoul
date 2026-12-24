// src/screens/CreatePost/useLocationSearch.js
import { logger as __log } from '../../utils/Logger.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { searchLocations } from '../../utils/nominatimClient.js';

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
        const mapped = await searchLocations(trimmed, {
          limit,
          signal: controller.signal,
          force: reloadTick > 0,
        });
        if (!controller.signal.aborted) {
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

