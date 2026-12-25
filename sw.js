const V = 61;
const CACHE = 'mishkat-v' + V;
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'version.json',
  'styles.css?v=' + V, 'js/app.js?v=' + V, 'js/player.js?v=' + V, 'js/db.js?v=' + V, 'js/subs.js?v=' + V, 'js/icons.js?v=' + V, 'js/ai.js?v=' + V, 'js/vendor/mp4box.all.min.js',
  'icons/icon-192.png', 'icons/icon-612.png', 'icons/icon-maskable-612.png',
  'demo/index.json?v=' + V
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // never intercept range requests (video seeking)
  if (req.headers.has('range')) return;
  const isNav = req.mode === 'navigate';
  if (isNav) {
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('index.html', copy)).catch(() => {});
        return res;
      }).catch(() => caches.match('index.html'))
    );
    return;
  }
  const isCode = /\.(js|css|json|webmanifest)$/.test(url.pathname);
  if (isCode) {
    // always try the network first for code, so a new version is never stuck behind the cache
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(req).then((hit) => hit || caches.match('index.html')))
    );
    return;
  }
  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req, { cache: 'no-store' }).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match('index.html'));
    })
  );
});
