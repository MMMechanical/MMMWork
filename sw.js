// MMMWork service worker: open instantly from cache, refresh in the background.
const CACHE = 'mmm-shell-v1';
const SHELL = ['./index.html', './firebase-config.js', './logo.png', './icon-192.png', './manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const isShell = u => u.origin === self.location.origin && !u.pathname.includes('/__');
const isSdk = u => u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/firebasejs/');
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (isSdk(u)) { // versioned files: cache forever
    e.respondWith(caches.open(CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }))));
    return;
  }
  if (!isShell(u)) return;
  const key = (u.pathname.endsWith('/') ? u.pathname + 'index.html' : u.pathname) + (u.pathname.endsWith('.js') ? u.search : '');
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(key);
    const net = fetch(u.href, { cache: 'no-cache', credentials: 'same-origin' }).then(async r => {
      if (r.ok) {
        const isHtml = key.endsWith('.html');
        if (isHtml && hit) { const [a, b] = await Promise.all([hit.clone().text(), r.clone().text()]); if (a !== b) { await c.put(key, r.clone()); const cl = await self.clients.matchAll(); cl.forEach(x => x.postMessage({ type: 'updated' })); return r; } }
        await c.put(key, r.clone());
      }
      return r;
    }).catch(() => hit);
    return hit || net;
  }));
});
