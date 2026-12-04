/* Firebase Messaging Service Worker for background push notifications */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    data = { title: 'Arvdoul', body: event.data ? event.data.text() : 'New notification' };
  }

  const rawUrl = data.notification?.click_action
    || data.click_action
    || data.url
    || data.data?.click_action
    || data.data?.url
    || '/notifications';
  const title = data.notification?.title || data.title || 'Arvdoul';
  const options = {
    body: data.notification?.body || data.body || 'You have a new notification',
    icon: data.notification?.icon || '/icons/icon.png',
    badge: '/icons/icon.png',
    data: {
      ...(data.data || {}),
      url: rawUrl || '/notifications',
    },
    tag: data.tag || null,
    renotify: !!data.renotify,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = event.notification.data?.url || event.notification.data?.click_action || '/notifications';
  const url = typeof raw === 'string' && raw.trim() ? raw : '/notifications';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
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
