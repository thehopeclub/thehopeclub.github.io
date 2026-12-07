// Lets the community be installed like an app. It keeps nothing offline, so members always see the newest chat.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// Notifications: members turn these on themselves in the menu and can turn them off again.
self.addEventListener('push', (e) => {
  let j = {}; try { j = e.data ? e.data.json() : {}; } catch (_) {}
  const d = j.data || j.notification || j;
  e.waitUntil(self.registration.showNotification(d.title || 'The Mystery of Jesus', {
    body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/community.html' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/community.html';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
