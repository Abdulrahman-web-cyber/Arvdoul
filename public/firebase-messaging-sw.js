/* Firebase Messaging Service Worker for background push notifications */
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

self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  if (event.data?.type !== 'SHOW_NOTIFICATION') return;
  const payload = event.data.payload || {};
  const options = {
    body: payload.message || payload.body || 'You have a new notification',
    icon: '/icons/icon.png',
    badge: '/icons/icon.png',
    silent: false,
    vibrate: [120, 60, 120],
    data: { url: safeNotificationUrl(payload.actionUrl) },
    tag: payload.id ? `arvdoul-${payload.id}` : undefined,
  };
  if (Array.isArray(payload.actions) && payload.actions.length > 0) {
    options.actions = payload.actions;
  }
  event.waitUntil(self.registration.showNotification(payload.title || 'Arvdoul', options));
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
