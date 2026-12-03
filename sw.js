'use strict';

const CACHE_NAME = 'spellscape-v48ab7bdd';

// App shell files to cache on install
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './assets/icons/favicon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/icon-apple-touch.png',
  // Desktop shell modules
  './js/main.js',
  './js/desktop/desktop.css',
  './js/desktop/shell.js',
  './js/desktop/components/resizable.js',
  './js/desktop/views/deck.js',
  './js/desktop/views/search.js',
  './js/desktop/views/mydecks.js',
  './js/desktop/views/community.js',
  './js/desktop/views/account.js',
  './js/api.js',
  './js/cards.js',
  './js/parser.js',
];

// Install: pre-cache the app shell
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

// Activate: remove old caches
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

// Fetch strategy:
//   - App shell (same origin): cache-first, then update cache
//   - Scryfall card images (cards.scryfall.io): cache-first
//   - Everything else: network-first with cache fallback
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Skip non-GET and chrome-extension requests
  if (event.request.method !== 'GET') return;
  if (url.protocol === 'chrome-extension:') return;

  if (url.origin === self.location.origin) {
    // App shell: stale-while-revalidate
    event.respondWith(
      caches.match(event.request).then(cached => {
        const networkFetch = fetch(event.request).then(response => {
          if (response.ok) {
            caches.open(CACHE_NAME).then(c => c.put(event.request, response.clone()));
          }
          return response;
        }).catch(() => null);
        return cached || networkFetch;
      })
    );
    return;
  }

  if (url.hostname === 'cards.scryfall.io') {
    // Scryfall images: cache-first (images rarely change)
    event.respondWith(
      caches.match(event.request).then(cached => {
        if (cached) return cached;
        return fetch(event.request).then(response => {
          if (response.ok) {
            caches.open(CACHE_NAME).then(c => c.put(event.request, response.clone()));
          }
          return response;
        });
      })
    );
    return;
  }

  // All else (Scryfall API): network-first
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
