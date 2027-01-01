// Koop service worker: offline-first app shell.
const CACHE = 'koop-v0.1.13';
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html', './icon.svg', './manifest.webmanifest'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // The docs site is published next to the app and isn't part of it: caching it as a page would replace the app.
  if (url.pathname.includes('/docs/')) return;
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/koop') || url.pathname.endsWith('/version.json')) return;
  if (req.mode === 'navigate') {
    // network first so updates arrive, cache fallback for offline
    e.respondWith(fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('./index.html', copy)); return res; }).catch(() => caches.match('./index.html')));
    return;
  }
  // stale-while-revalidate for assets (hashed filenames make this safe)
  e.respondWith(caches.match(req).then((hit) => {
    const net = fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; }).catch(() => hit);
    return hit || net;
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const noteId = e.notification.data && e.notification.data.noteId;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((list) => {
    for (const c of list) { c.postMessage({ type: 'open-note', noteId }); return c.focus(); }
    return self.clients.openWindow('./#note/' + (noteId || ''));
  }));
});
