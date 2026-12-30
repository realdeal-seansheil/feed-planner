// Offline shell: serve the app (and the Firebase SDK) from cache, refresh in the background.
// Firestore keeps its own offline copy of the log; its network calls are not touched here.
const CACHE = 'fp-shell-v6';
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'fb.js', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png',
  SDK + 'firebase-app.js', SDK + 'firebase-auth.js', SDK + 'firebase-firestore.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sdk = u.href.startsWith(SDK);
  if (u.origin !== location.origin && !sdk) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: !sdk });
    if (hit && sdk) return hit;
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
