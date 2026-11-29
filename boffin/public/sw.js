self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data?.title === 'string' && data.title ? data.title : 'Boffin';
  const body = typeof data?.body === 'string' ? data.body : '';
  const url = notificationUrl(data?.url);
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { url: url.href },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = notificationUrl(event.notification.data?.url);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        const openUrl = new URL(client.url);
        if (openUrl.origin === targetUrl.origin && openUrl.pathname === targetUrl.pathname) {
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl.href);
    }),
  );
});

function notificationUrl(url) {
  const home = new URL('/', self.location.origin);
  if (typeof url !== 'string') {
    return home;
  }
  try {
    const target = new URL(url, home);
    return target.origin === home.origin ? target : home;
  } catch {
    return home;
  }
}
