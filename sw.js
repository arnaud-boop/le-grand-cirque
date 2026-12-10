// Le Grand Cirque: offline start of the installed app.
// Always the network first: fresh code arrives as before, and an old version can never get stuck.
// Without a network (or no answer within 8 seconds), the last copy kept here. The logbooks themselves come
// from GitHub; offline, the site shows the copy it already keeps in the browser (localStorage).
// Only the site's own files are kept (not GitHub, not other services), each once, without its ?v=.
const CACHE = 'grand-cirque-1';
const SHELL = ['./', 'index.html', 'app.js', 'airports.js', 'world.js', 'manifest.webmanifest',
  'lib/maplibre-gl.js', 'lib/maplibre-gl.css', 'lib/chart.umd.min.js', 'lib/fonts/fonts.css',
  'lib/fonts/Fraunces-latin.woff2', 'lib/fonts/Fraunces-latin-ext.woff2', 'lib/fonts/Inter-latin.woff2',
  'lib/fonts/Inter-latin-ext.woff2', 'lib/fonts/IBMPlexMono-latin.woff2', 'lib/fonts/IBMPlexMono-latin-ext.woff2',
  'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const keyOf = req => { const u = new URL(req.url); u.search = ''; u.hash = ''; return u.pathname.endsWith('/') ? new URL('index.html', u).href : u.href; };

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  // Videos go straight to the network: too big to keep, and read in pieces
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/version.txt') || url.pathname.endsWith('.mp4') || url.pathname.includes('/__gh')) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), key = keyOf(req);
    const net = fetch(req).then(r => {
      if (r.ok && r.type === 'basic') cache.put(key, r.clone()).catch(() => {});
      return r;
    });
    const timeout = new Promise(res => setTimeout(res, 8000));
    try {
      const r = await Promise.race([net, timeout.then(() => cache.match(key))]);
      if (r) return r;
      return await net;
    } catch (err) {
      const hit = await cache.match(key);
      if (hit) return hit;
      if (req.mode === 'navigate') { const page = await cache.match(new URL('index.html', self.registration.scope).href); if (page) return page; }
      throw err;
    }
  })());
});
