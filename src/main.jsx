// src/main.jsx

import { logger as __log } from './utils/Logger.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import AppBootstrap from './app/AppBootstrap.jsx';
import { initI18n } from './i18n/index.js';
import { backgroundSyncService } from './services/BackgroundSyncService.js';
import { syncAdaptiveDocumentAttributes } from './utils/deviceCapabilities.js';
import { tokens } from './design-system/tokens.js';
import { markAppMilestone } from './utils/devLoadDiagnostics.js';
import './styles/tailwind.css';

markAppMilestone('mainEntry', 'Entry bundle evaluated');

// CRITICAL POLYFILL: window.matchMedia
// Framer Motion's useReducedMotion, ThemeProvider and useMediaQuery call
// window.matchMedia unconditionally. Some embedded webviews / preview iframes
// do not implement it - which previously crashed the Intro screen into its
// error boundary ("Temporary Glitch") on every launch. The index.html inline
// script covers first paint; this covers HMR / any import-order edge case.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = function (query) {
    return {
      matches: false,
      media: query || '',
      onchange: null,
      addListener: function () {},
      removeListener: function () {},
      addEventListener: function () {},
      removeEventListener: function () {},
      dispatchEvent: function () {
        return false;
      },
    };
  };
}

// PWA SERVICE WORKER LIFECYCLE
// Production: register the SW after first paint (network-first shell + cached
// versioned assets only — see public/sw.js). Dev: never register; instead
// UNREGISTER any stale SW and purge its caches. A v1 SW that cache-first'd
// dev module URLs (/src/**) served stale modules after source rewrites, which
// broke every lazy route with "Failed to fetch dynamically imported module".
// This self-heals browsers that still have the poisoned SW installed.
function setupServiceWorker() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').then(
        (registration) => {
          // Keep the SW fresh: check for updates when the tab regains focus.
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              registration.update().catch((e) => {
                __log.warn('Service-worker update failed', e?.message);
              });
            }
          });

          // Background Sync: the worker cannot open the app's IndexedDB queue,
          // so it posts a wake-up message and the page drains through the one
          // canonical sync engine. Without this listener `registration.sync`
          // was registered but nothing ever ran.
          navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type !== 'ARVDOUL_BACKGROUND_SYNC') return;
            const port = event.ports?.[0];
            Promise.resolve(backgroundSyncService.triggerQueueDrain())
              .catch((e) => __log.warn('Background sync drain failed', e?.message))
              .finally(() => port?.postMessage({ type: 'ARVDOUL_BACKGROUND_SYNC_DONE' }));
          });
          Promise.resolve(backgroundSyncService.registerBackgroundSync())
            .catch((e) => __log.warn('Background sync registration failed', e?.message));
        },
        (err) => __log.warn('⚠️ ServiceWorker registration failed:', err)
      );
    });
  } else if (import.meta.env.DEV) {
    // Dev server: defer stale SW/cache cleanup off frame-1 startup so React & auth initialize unobstructed.
    const runDevSwCleanup = () => {
      const pushGranted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        const targets = registrations.filter((reg) => {
          const scriptUrl = reg?.active?.scriptURL || reg?.installing?.scriptURL || reg?.waiting?.scriptURL || '';
          return !(pushGranted && scriptUrl.endsWith('/sw.js'));
        });
        if (targets.length === 0) return null;
        return Promise.all(targets.map((reg) => reg.unregister()));
      }).then(() => {
        if (window.caches && typeof window.caches.keys === 'function') {
          return window.caches.keys().then((keys) => (
            keys.length > 0 ? Promise.all(keys.map((k) => window.caches.delete(k))) : null
          ));
        }
        return null;
      }).catch((e) => {
        __log.warn('Dev SW cleanup failed', e?.message);
      });
    };
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(runDevSwCleanup, { timeout: 1500 });
    } else {
      setTimeout(runDevSwCleanup, 600);
    }
  }
}
setupServiceWorker();

// Apply Lite Mode / reduced-transparency classes before React's first commit so a
// low-end device never paints one frame of the heavy blur/shimmer treatment.
syncAdaptiveDocumentAttributes();

// Initialize app
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

const root = createRoot(rootElement);

// Internationalization: resolves the browser language + RTL direction.
// Non-blocking - the app renders immediately with the fallback locale and
// re-renders once i18n is ready (react-i18next handles the re-render).
initI18n().catch((err) => __log.warn('⚠️ i18n init failed (fallback: English):', err.message));

// Remove legacy loading overlays left outside #root by older HTML shells after
// React commits its first frame. Never mutate #root before React's atomic commit.
const removeStaleBootNodes = () => {
  const selectors = ['.app-loading', '.av-boot'];
  selectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((el) => {
      if (!rootElement.contains(el) && el.parentNode) {
        el.parentNode.removeChild(el);
      }
    });
  });
};

try {

  // Render app
  markAppMilestone('reactRootRenderRequested', 'React root render requested');
  root.render(
    <React.StrictMode>
      <AppBootstrap />
    </React.StrictMode>
  );

  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(removeStaleBootNodes);
  } else {
    removeStaleBootNodes();
  }

  
} catch (error) {
  __log.error('❌ Fatal error:', error);
  
  // Show error screen using safe DOM APIs (never innerHTML with untrusted error strings)
  const overlay = document.createElement('div');
  overlay.style.cssText = `position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,${tokens.color.bg.dark} 0%,#1a1a1a 100%);color:white;padding:20px;text-align:center;z-index:99999;`;

  const card = document.createElement('div');
  const heading = document.createElement('h1');
  heading.style.cssText = 'font-size:24px;font-weight:bold;margin-bottom:16px;';
  heading.textContent = 'Critical Error';

  const msg = document.createElement('p');
  msg.style.cssText = 'margin-bottom:24px;opacity:0.8;';
  msg.textContent = error?.message || 'Unknown error';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.style.cssText = `background:${tokens.color.brand.indigo};color:white;border:none;padding:12px 24px;border-radius:8px;font-weight:600;cursor:pointer;`;
  btn.textContent = 'Reload App';
  btn.addEventListener('click', () => window.location.reload());

  card.append(heading, msg, btn);
  overlay.appendChild(card);
  rootElement.replaceChildren(overlay);
}