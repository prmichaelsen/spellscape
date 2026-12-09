'use strict';

const CACHE_NAME = 'spellscape-vfbbee775';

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

// Activate: remove old caches, then claim clients and notify them so the
// page can reload to pick up the new app shell.
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
      .then(() =>
        // Tell every open page that a new SW has taken control.
        // The page listens for 'controllerchange' and reloads.
        self.clients.matchAll({ type: 'window' }).then(clients =>
          clients.forEach(c => c.postMessage({ type: 'SW_UPDATED' }))
        )
      )
  );
});

// Fetch strategy:
//   - Navigation (HTML): network-first — always fetch the latest index.html
//     so a new deploy is picked up on the next page load. Falls back to cache
//     when offline.
//   - Other same-origin assets: stale-while-revalidate — serve from cache
//     while updating in the background. Clone the response BEFORE returning
//     it, because response.clone() throws once the body is consumed.
//   - Scryfall card images (cards.scryfall.io): cache-first (images rarely
//     change). Same clone-before-return discipline.
//   - Everything else: network-first with cache fallback.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Skip non-GET and chrome-extension requests
  if (event.request.method !== 'GET') return;
  if (url.protocol === 'chrome-extension:') return;

  if (url.origin === self.location.origin) {
    // Navigation (HTML page loads): network-first so users always receive
    // the latest index.html after a deploy.
    if (event.request.mode === 'navigate') {
      event.respondWith(
        fetch(event.request)
          .then(response => {
            if (response.ok) {
              const copy = response.clone(); // clone before body is consumed
              caches.open(CACHE_NAME).then(c => c.put(event.request, copy));
            }
            return response;
          })
          .catch(() => caches.match(event.request))
      );
      return;
    }

    // App shell assets: stale-while-revalidate
    event.respondWith(
      caches.match(event.request).then(cached => {
        const networkFetch = fetch(event.request).then(response => {
          if (response.ok) {
            const copy = response.clone(); // clone before body is consumed
            caches.open(CACHE_NAME).then(c => c.put(event.request, copy));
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
            const copy = response.clone(); // clone before body is consumed
            caches.open(CACHE_NAME).then(c => c.put(event.request, copy));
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
