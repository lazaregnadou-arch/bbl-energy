/* Service worker BBL Energy : la page est mise en cache pour s'ouvrir hors connexion ; les appels /api/ et les ressources d'autres sites (tuiles OpenStreetMap) ne passent jamais par le service worker. */
const C = 'bbl-v7';
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.add('./'))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== self.location.origin || u.pathname.indexOf('/api/') >= 0) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok && (u.pathname === '/' || u.pathname.endsWith('/index.html'))) { const k = r.clone(); caches.open(C).then(c => c.put('./', k)); } return r; }).catch(() => caches.match('./')));
});
