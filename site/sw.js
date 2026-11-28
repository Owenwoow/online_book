// Service Worker for 《蛊真人》 PWA Reader
const SHELL_CACHE = 'gzr-shell-__BUILD_VERSION__';
const CHUNK_CACHE = 'gzr-book-chunks-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
  './css/themes.css?v=__BUILD_VERSION__',
  './css/base.css?v=__BUILD_VERSION__',
  './css/reader.css?v=__BUILD_VERSION__',
  './js/app.js?v=__BUILD_VERSION__',
  './js/store.js',
  './js/book.js',
  './js/reader.js',
  './js/sync.js',
  './js/qrcode.js',
  './js/tts.js',
  './js/ui.js',
  './book/meta.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('gzr-shell-') && k !== SHELL_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept GitHub API calls or cross-origin requests
  if (url.origin !== self.location.origin) return;

  // Book chunks: cache-first in CHUNK_CACHE
  if (url.pathname.includes('/book/chunks/')) {
    event.respondWith(
      caches.open(CHUNK_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const fresh = await fetch(req);
        if (fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      })
    );
    return;
  }

  // App shell (HTML/CSS/JS/meta): network-first with cache fallback so updates apply immediately
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined)))
  );
});
