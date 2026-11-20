const CACHE_NAME = 'obgyne-portal-simple-cache-v27-0-0-alpha-28';
const APP_FILES = [
  '/',
  '/index.html',
  '/styles.css?v=27.0.0-alpha.28',
  '/inventory.css?v=27.0.0-alpha.28',
  '/dispensing.css?v=27.0.0-alpha.28',
  '/storage.js?v=27.0.0-alpha.28',
  '/cloud-database.js?v=27.0.0-alpha.28',
  '/sync.js?v=27.0.0-alpha.28',
  '/users.js?v=27.0.0-alpha.28',
  '/inventory.js?v=27.0.0-alpha.28',
  '/dispensing.js?v=27.0.0-alpha.28',
  '/app.js?v=27.0.0-alpha.28',
  '/manifest.json',
  '/assets/logo.png',
  '/assets/doctor-signature.png',
  '/assets/icon-32.png',
  '/assets/icon-192.png',
  '/assets/icon-512.png'
];
// Only the application shell belongs in the offline cache. Authenticated
// snapshots and Local Hub responses must always reach the live server.
const APP_PATHS = new Set(APP_FILES.map(path => new URL(path, self.location.origin).pathname));

self.addEventListener('install', event => {
  event.waitUntil(Promise.all([
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)),
    self.skipWaiting()
  ]));
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'ACTIVATE_UPDATE') {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(key =>
      key.startsWith('obgyne-portal-') && key !== CACHE_NAME ? caches.delete(key) : null
    ))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !APP_PATHS.has(url.pathname)) return;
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
          if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
          return response;
        })
        .catch(() => caches.match(event.request).then(r => {
          if (r) return r;
          if (event.request.mode === 'navigate') return caches.match('/index.html');
          return Response.error();
        }))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
      const copy = response.clone();
      if (response.ok) caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
      return response;
    }))
  );
});
