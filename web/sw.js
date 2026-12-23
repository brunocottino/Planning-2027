// Planning: l'app si apre anche senza rete. I dati (/api) non passano mai dalla cache.
const V = 'planning-v10';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/apple-touch-icon.png', '/icon.svg'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).catch(() => {})); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
const keep = (key, res) => { if (res.ok) { const c = res.clone(); caches.open(V).then(x => x.put(key, c)); } return res; };
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (r.mode === 'navigate' && u.pathname !== '/' && u.pathname !== '/index.html') return; // altre pagine: solo rete
  if (r.mode === 'navigate') {
    // prima la rete (versione nuova), senza rete la copia salvata
    e.respondWith(fetch(r).then(res => keep('/', res)).catch(() => caches.match('/', { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(r).then(hit => {
    const net = fetch(r).then(res => keep(r, res));
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  }));
});
