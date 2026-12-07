// Service worker: makes the game load fast and work offline after the first visit.
//  - Your own files (html/js/css): network first (so edits show up), cache as the fallback.
//  - CDN libraries (pinned versions) and .glb models: cache first (big, never change).
// Bump VERSION to force every device to drop old cached files.
const VERSION = 'gmm-v3';
const SHELL = [
  './', './index.html', './manifest.webmanifest',
  './src/style.css', './src/main.js', './src/input.js', './src/world.js', './src/props.js', './src/character.js', './src/character-loader.js', './src/wasm.js',
  './icons/icon-192.png', './icons/icon-512.png',
];
const CDN_HOSTS = ['cdn.jsdelivr.net'];
const NETWORK_TIMEOUT_MS = 4000;   // on a bad connection, fall back to the cache instead of hanging

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function put(req, res) {
  if (res && res.ok) { const c = await caches.open(VERSION); await c.put(req, res.clone()); }
  return res;
}

async function cacheFirst(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  return put(req, await fetch(req));
}

async function networkFirst(req) {
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), NETWORK_TIMEOUT_MS));
    return await put(req, await Promise.race([fetch(req), timeout]));
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') { const page = await caches.match('./index.html'); if (page) return page; }
    throw err;
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === location.origin;
  if (!same && !CDN_HOSTS.includes(url.hostname)) return;     // leave everything else alone
  const heavy = !same || url.pathname.endsWith('.glb');
  e.respondWith(heavy ? cacheFirst(req) : networkFirst(req));
});
