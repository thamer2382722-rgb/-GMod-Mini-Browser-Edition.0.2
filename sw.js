
// GMod Mini Browser Edition — Service Worker
// Version 4: corrected file list

const VERSION = 'gmm-v114-r38-source-conversion';
// Large menu artwork is cached as it is shown and kept across versions.
const BACKGROUND_CACHE = 'gmm-menu-backgrounds';

const SHELL = [
  './',
  './index.html',
  './src/style.css?v=swep-2',
  './src/addons.css',
  './src/startup-menu.css',
  './src/menu-backgrounds.js?v=1',
  './src/player-model.css',
  './src/player-model.js?v=4',
  './src/map-button-fix.css?v=2',
  './src/map-menu.css?v=1',
  './public/maps/thumbs/gm_construct.jpg',
  './public/maps/thumbs/gm_flatgrass.jpg',
  './src/touch-controls.css',
  './src/touch-controls.js',
  './src/main.js',
  './src/source-anim-retarget.js?v=4',
  './src/npc.js?v=2',
  './public/animations/source_male.json?v=3',
  './src/multiplayer.js',
  './src/addon-manager.js',
  './src/addon-report.js',
  './src/addon-assets.js', './src/bsp.js', './src/addon-map.js', './src/vpk.js',
  './src/shaders/gmod-visual-effects.js?v=3',
  './src/addon-vfs.js',
  './src/vendor/lzma-decode.js',
  './src/addon-ai.js',
  './src/lua-runtime.js?v=swep-2',
  './src/lua-worker.js?v=swep-2',
  './src/gma.js',
  './src/gma-worker.js', './src/vtf.js', './src/source-mdl-anim.js', './src/source-model.js', './src/addon-weapon-view.js', './src/addon-library.js', './src/phy.js', './src/source-ragdoll.js', './public/models/male_07.phy',
  './src/source-addon-loader.js',
  './src/vendor/source-engine/SourceModelLoader.js',
  './src/vendor/source-engine/MDLLoader.js',
  './src/vendor/source-engine/VVDLoader.js',
  './src/vendor/source-engine/VTXLoader.js',
  './src/vendor/source-engine/VMTLoader.js',
  './src/map-loader.js?v=3',
  './src/map-grid.js?v=1',
  './src/character-loader.js',
  './src/gravgun-animation.js',
  './gravgun-preview.html'
];

const CDN_HOSTS = ['cdn.jsdelivr.net', 'esm.sh'];

const NETWORK_TIMEOUT_MS = 4000;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => key !== VERSION && key !== BACKGROUND_CACHE)
            .map(key => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function put(request, response) {
  if (response && response.ok) {
    const cache = await caches.open(VERSION);
    await cache.put(request, response.clone());
  }
  return response;
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  return put(request, await fetch(request));
}

async function networkFirst(request) {
  try {
    const timeout = new Promise((_, reject) => {
      setTimeout(
        () => reject(new Error('Network timeout')),
        NETWORK_TIMEOUT_MS
      );
    });

    const response = await Promise.race([
      fetch(request),
      timeout
    ]);

    return put(request, response);

  } catch (error) {
    const cached = await caches.match(request, {
      ignoreSearch: true
    });

    if (cached) return cached;

    if (request.mode === 'navigate') {
      const page = await caches.match('./index.html');
      if (page) return page;
    }

    throw error;
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (!sameOrigin && !CDN_HOSTS.includes(url.hostname)) {
    return;
  }

  if (url.pathname.includes('/public/backgrounds/')) {
    event.respondWith(caches.open(BACKGROUND_CACHE).then(async cache => {
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    }));
    return;
  }

  const heavy =
    !sameOrigin || url.pathname.endsWith('.glb');

  event.respondWith(
    heavy
      ? cacheFirst(request)
      : networkFirst(request)
  );
});
