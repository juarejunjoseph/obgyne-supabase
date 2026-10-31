const CACHE_NAME = 'obgyne-portal-simple-cache-v27-0-0-alpha-27';
const APP_FILES = [
  '/',
  '/index.html',
  '/styles.css?v=27.0.0-alpha.27',
  '/inventory.css?v=27.0.0-alpha.27',
  '/dispensing.css?v=27.0.0-alpha.27',
  '/storage.js?v=27.0.0-alpha.27',
  '/cloud-database.js?v=27.0.0-alpha.27',
  '/sync.js?v=27.0.0-alpha.27',
  '/users.js?v=27.0.0-alpha.27',
  '/inventory.js?v=27.0.0-alpha.27',
  '/dispensing.js?v=27.0.0-alpha.27',
  '/app.js?v=27.0.0-alpha.27',
  '/manifest.json',
  '/assets/logo.png',
  '/assets/icon-32.png',
  '/assets/icon-192.png',
  '/assets/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(key => key !== CACHE_NAME ? caches.delete(key) : null)))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  const isCore = url.origin === self.location.origin && (
    url.pathname === '/' || url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/app.js') || url.pathname.endsWith('/styles.css') ||
    url.pathname.endsWith('/storage.js') || url.pathname.endsWith('/cloud-database.js') || url.pathname.endsWith('/sync.js') || url.pathname.endsWith('/users.js') ||
    url.pathname.endsWith('/inventory.js') || url.pathname.endsWith('/inventory.css')
  );

  if (isCore) {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match(event.request).then(r => r || caches.match('/index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
      return response;
    }))
  );
});
