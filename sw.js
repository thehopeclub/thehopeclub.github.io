// Lets the community be installed like an app. It keeps nothing offline, so members always see the newest chat.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
