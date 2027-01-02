/* ARVDOUL Service Worker — production PWA
 *
 * v3 (2026-11): user-driven update flow.
 * v2 (2026-08): hardened fetch strategy.
 *
 * CRITICAL FIX: v1 cache-first'd EVERY same-origin GET — including unversioned
 * dev-mode module URLs (under /src/) and non-hashed scripts. When source
 * files are rewritten or removed (e.g. seedPosts.js deletion), the SW kept
 * serving the stale cached modules, so every lazy route failed with
 * "Failed to fetch dynamically imported module". v2 only ever caches:
 *   1. navigation responses (network-first, app-shell fallback), and
 *   2. versioned production static assets (/assets/ hashed bundles) and
 *      the small precache list (icons/logos/manifest).
 * Everything else (dev modules, HMR, APIs) passes through untouched.
 *
 * v3: install no longer calls skipWaiting(); the new worker waits until the
 * in-app SWUpdateBanner posts SKIP_WAITING, so "Update available" is reachable.
 */

const CACHE_NAME = 'arvdoul-v9';
const PRECACHE_URLS = ['/', '/index.html', '/manifest.json', '/icons/icon.png', '/assets/default-profile.png'];
// A navigation must not wait indefinitely for a slow network before showing
// the cached shell. Network-first remains the update path, but after this
// window the installed app opens from cache and the network response refreshes
// it for the next launch.
const NAVIGATION_NETWORK_TIMEOUT_MS = 1200;

/** Only a same-origin path may become a notification target. */
function safeNotificationUrl(value) {
  if (typeof value !== 'string') return '/notifications';
  const trimmed = value.trim();
  if (!trimmed) return '/notifications';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\') && !/[\s\\]/.test(trimmed)) {
    return trimmed;
  }
  try {
    const url = new URL(trimmed, self.location.origin);
    if (url.origin === self.location.origin) return `${url.pathname}${url.search}${url.hash}`;
  } catch (err) {
    // fall through to the inbox
  }
  return '/notifications';
}

// File extensions safe for cache-first (versioned bundles + static media).
const STATIC_EXT_RE = /\.(?:js|css|png|jpe?g|gif|webp|svg|avif|woff2?|ttf|otf|eot|ico|mp4|webm|mp3|m4a|ogg|wasm|json)$/i;

/** A static URL must never accept the SPA shell as its response.
 *  Firebase Hosting used to rewrite a removed /assets/chunk.js request to
 *  index.html with HTTP 200. Caching that under the .js URL made the failure
 *  survive reloads and produced a misleading MIME/syntax error. Treat an HTML
 *  response for a static extension as an unavailable asset and do not cache it.
 */
function isHtmlResponseForStatic(response) {
  if (!response) return false;
  const contentType = response.headers.get('content-type') || '';
  return /(?:^|\/|\s)text\/html\b/i.test(contentType);
}

/** True only for URLs that are safe to serve cache-first: production hashed
 *  bundles (/assets/<name>-<hash>.js|css) or precached static media. */
function isVersionedStatic(url) {
  const { pathname } = url;
  // Vite/Rollup production build output lives under /assets/ with hashed names.
  if (pathname.startsWith('/assets/')) return STATIC_EXT_RE.test(pathname);
  // Dev-server URLs and any unversioned source path are NEVER cached.
  if (pathname.startsWith('/src/')) return false;
  if (pathname.startsWith('/@vite') || pathname.startsWith('/@id') || pathname.startsWith('/@fs')) return false;
  if (pathname.startsWith('/node_modules/')) return false;
  // Precached static media (icons, logos, manifest, default assets).
  return PRECACHE_URLS.includes(pathname) && STATIC_EXT_RE.test(pathname);
}

self.addEventListener('install', (event) => {
  // Do NOT skipWaiting(): a new worker must wait until the user accepts the
  // in-app "Update available" prompt (which posts SKIP_WAITING). Self-activating
  // here meant the update banner could never appear and the app silently swapped
  // the running bundle.
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// User accepted the update prompt: let the waiting worker take over.
self.addEventListener('message', (event) => {
  // Only honour messages from our own origin (defence-in-depth: a same-origin
  // check stops a cross-origin frame from driving worker activation).
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Background Sync: the page registers `arvdoul-sync` / `message-queue`, but a
// service worker cannot touch the app's IndexedDB queue directly. Wake every
// controlled window and let the page drain the canonical offline queue.
self.addEventListener('sync', (event) => {
  event.waitUntil((async () => {
    const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (clientList.length === 0) throw new Error('no client available to drain the offline queue');
    await Promise.all(clientList.map((client) => new Promise((resolve) => {
      const channel = new MessageChannel();
      // A page that never acknowledges (backgrounded/closed) must not keep the
      // sync event alive forever; the queue drains on the next wake-up instead.
      const timer = setTimeout(() => resolve(), 15000);
      channel.port1.onmessage = () => {
        clearTimeout(timer);
        resolve();
      };
      client.postMessage({ type: 'ARVDOUL_BACKGROUND_SYNC', tag: event.tag }, [channel.port2]);
    })));
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // cross-origin (CDN/Stripe/Firestore) passes through

  // Navigations: network-first with a bounded wait, then the cached app shell.
  // The previous unbounded `fetch(request)` could hold a PWA launch for the
  // full transport timeout on a poor network before serving a cached shell.
  if (request.mode === 'navigate') {
    const networkResponse = fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => null);
    const timeout = new Promise((resolve) => {
      setTimeout(() => resolve(null), NAVIGATION_NETWORK_TIMEOUT_MS);
    });
    event.respondWith((async () => {
      const fresh = await Promise.race([networkResponse, timeout]);
      if (fresh) return fresh;
      const cached = await caches.match('/index.html');
      if (cached) return cached;
      const late = await networkResponse;
      if (late) return late;
      return new Response('Arvdoul is offline. Reconnect and try again.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    })());
    return;
  }

  // Versioned static assets: cache-first, then network + background cache update.
  if (isVersionedStatic(url)) {
    event.respondWith(
      caches.match(request).then(async (cached) => {
        if (cached && !isHtmlResponseForStatic(cached)) return cached;
        if (cached) {
          // A previous worker (or a Hosting rewrite) may already have stored
          // the SPA shell under this asset URL. Delete it and fetch the real
          // asset instead of serving HTML as JavaScript forever.
          const cache = await caches.open(CACHE_NAME);
          await cache.delete(request);
        }
        return fetch(request).then((response) => {
          if (isHtmlResponseForStatic(response)) {
            return new Response('Asset unavailable', {
              status: 404,
              headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            });
          }
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // Everything else (dev-mode modules, HMR, API calls, unversioned scripts):
  // let the browser handle it — never intercept, never cache.
});

/* ================= FCM PUSH NOTIFICATIONS ================= */
// A foreground FCM message is handled by the page (`onMessage`), which posts
// this message so the notification is rendered through the same service worker
// as a background push. Without this listener the post was a no-op and
// foreground notifications never appeared.
self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data?.type !== 'SHOW_NOTIFICATION') return;
  const payload = event.data.payload || {};
  const title = payload.title || 'Arvdoul';
  const options = {
    body: payload.message || payload.body || 'You have a new notification',
    icon: '/icons/icon.png',
    badge: '/icons/icon.png',
    silent: false,
    vibrate: [120, 60, 120],
    data: {
      url: safeNotificationUrl(payload.actionUrl),
      notificationId: payload.id || null,
      type: payload.type || 'general',
    },
    tag: payload.id ? `arvdoul-${payload.id}` : undefined,
  };
  if (Array.isArray(payload.actions) && payload.actions.length > 0) {
    options.actions = payload.actions;
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { title: 'Arvdoul', body: event.data ? event.data.text() : 'New notification' };
  }

  const rawUrl = safeNotificationUrl(
    data.notification?.click_action
    || data.fcmOptions?.link
    || data.webpush?.fcm_options?.link
    || data.clickAction
    || data.click_action
    || data.url
    || data.data?.clickAction
    || data.data?.click_action
    || data.data?.url
    || '/notifications'
  );
  const title = data.notification?.title || data.title || 'Arvdoul';
  const resolvedTag = data.tag
    ? String(data.tag)
    : (data.data?.notificationId ? `arvdoul-${String(data.data.notificationId)}` : undefined);
  const options = {
    body: data.notification?.body || data.body || 'You have a new notification',
    icon: data.notification?.icon || '/icons/icon.png',
    badge: '/icons/icon.png',
    silent: false,
    vibrate: [120, 60, 120],
    data: {
      ...(data.data || {}),
      url: rawUrl || '/notifications',
    },
    ...(resolvedTag ? { tag: resolvedTag } : {}),
    renotify: !!data.renotify,
  };

  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A visible tab announces this in-app; showing an OS banner as well would
    // double-alert the user. A hidden/closed tab still gets the system banner.
    const hasVisibleClient = clients.some((client) => client.visibilityState === 'visible');
    const jobs = [];
    if (!hasVisibleClient) jobs.push(self.registration.showNotification(title, options));
    jobs.push(Promise.allSettled(clients.map((client) => {
      try {
        client.postMessage({
          type: 'PUSH_RECEIVED',
          title,
          body: options.body,
          pushType: data.data?.type || data.type || 'notification',
          conversationId: data.data?.conversationId || null,
          data: data.data || {},
        });
      } catch (err) {
        /* client disappeared between matchAll and postMessage */
      }
    })));
    await Promise.all(jobs);
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw =
    event.notification.data?.url ||
    event.notification.data?.clickAction ||
    event.notification.data?.click_action ||
    '/notifications';
  const url = safeNotificationUrl(raw);

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const sorted = [...clients].sort((a, b) => {
        const score = (c) => (c.focused ? 2 : (c.visibilityState === 'visible' ? 1 : 0));
        return score(b) - score(a);
      });
      for (const client of sorted) {
        if ('focus' in client) {
          try {
            client.postMessage({ type: 'ARVDOUL_NAVIGATE', url });
            return client.focus();
          } catch {
            return client.navigate(url).catch(() => client.focus());
          }
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});
