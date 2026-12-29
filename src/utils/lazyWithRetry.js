import { logIgnored } from './logIgnored.js';
import { Component, lazy } from 'react';
import { logger } from './Logger.js';
import { trackLoadSpan } from './devLoadDiagnostics.js';

const CHUNK_RELOAD_WINDOW_MS = 20_000;
const RETRY_DELAYS_MS = [150, 450, 1000];

export function isDynamicImportError(err) {
  const msg = String(err?.message || err || '');
  return (
    err?.name === 'ChunkLoadError' ||
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Failed to load module script') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('Loading chunk')
  );
}

export async function purgeServiceWorkerState() {
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
  } catch (err) {
    logger.warn('[Lazy] Service-worker unregister failed', { error: err?.message });
  }
  try {
    if (typeof window !== 'undefined' && window.caches?.keys) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
  } catch (err) {
    logger.warn('[Lazy] Cache purge failed', { error: err?.message });
  }
}

function isViteDevRuntime() {
  if (typeof process !== 'undefined' && process.env?.NODE_ENV === 'test') return false;
  return typeof import.meta !== 'undefined' && Boolean(import.meta.env?.DEV);
}

/**
 * `React.lazy` with bounded retries and a one-shot reload for stale-chunk
 * failures. A deploy replaces hashed assets while an old tab is open; the old
 * index keeps requesting a chunk the CDN no longer serves. Reloading once picks
 * up the new index instead of crashing the whole application.
 */
export function lazyWithRetry(loader, chunkKey, devModulePath = null) {
  return lazy(async () => {
    try {
      return await trackLoadSpan(
        {
          category: 'chunk',
          label: `Module: ${chunkKey || 'route'}`,
          reason: isViteDevRuntime()
            ? 'Vite dev server compiling & transforming route ESM graph'
            : 'Loading route chunk',
          target: devModulePath || chunkKey || 'route',
        },
        async () => {
          let lastErr;
          for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
            try {
              return await loader();
            } catch (err) {
              lastErr = err;
              const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
              if (offline || !isDynamicImportError(err) || attempt === RETRY_DELAYS_MS.length) break;
              await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
              // Chromium negatively caches failed bare ESM URLs in Vite dev; retry with a cache-buster.
              if (
                isViteDevRuntime() &&
                typeof window !== 'undefined' &&
                typeof devModulePath === 'string' &&
                devModulePath.startsWith('/src/')
              ) {
                try {
                  return await import(/* @vite-ignore */ `${devModulePath}?retry=${Date.now()}`);
                } catch (retryErr) {
                  lastErr = retryErr;
                }
              }
            }
          }
          throw lastErr;
        }
      );
    } catch (lastErr) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!offline && typeof window !== 'undefined' && isDynamicImportError(lastErr)) {
        try {
          const reloadKey = `arvdoul_chunk_reload:${chunkKey || 'route'}`;
          const purgeKey = `arvdoul_chunk_purge:${chunkKey || 'route'}`;
          const prev = Number(window.sessionStorage.getItem(reloadKey) || '0');
          const purged = Number(window.sessionStorage.getItem(purgeKey) || '0');
          if (!prev || Date.now() - prev > CHUNK_RELOAD_WINDOW_MS) {
            window.sessionStorage.setItem(reloadKey, String(Date.now()));
            window.location.reload();
            return await new Promise((_, reject) => setTimeout(() => reject(lastErr), 4000));
          }
          // A reload did not fix it, so a stale service worker is serving the old
          // index or cache. Purge once before giving up; the optional boundary
          // keeps the rest of the app usable if the network is still down.
          if (!purged || Date.now() - purged > CHUNK_RELOAD_WINDOW_MS) {
            window.sessionStorage.setItem(purgeKey, String(Date.now()));
            await purgeServiceWorkerState();
            window.location.reload();
            return await new Promise((_, reject) => setTimeout(() => reject(lastErr), 4000));
          }
        } catch (error) { logIgnored('src/utils/lazyWithRetry.js:97')(error);
          // sessionStorage may be restricted in hardened webviews
        }
      }
      throw lastErr;
    }
  });
}

/**
 * Keeps an optional, non-critical lazy surface (call banner, PWA prompt) from
 * taking the whole app down when its chunk is unavailable. The main routes keep
 * using GlobalErrorBoundary so a real screen failure is still surfaced.
 */
export class OptionalChunkBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    logger.warn('[Lazy] Optional surface unavailable', {
      error: error?.message,
      chunkError: isDynamicImportError(error),
    });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
