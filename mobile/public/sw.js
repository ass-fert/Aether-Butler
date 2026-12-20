const SHELL_CACHE = 'ai-butler-mobile-shell-v1'
const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') {
    return
  }
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) {
    return
  }
  if (
    url.pathname === '/ws' ||
    url.pathname === '/health' ||
    url.pathname.startsWith('/api/')
  ) {
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() =>
        caches
          .match('./index.html')
          .then((cached) => cached ?? caches.match('./')),
      ),
    )
    return
  }

  // Never cache token-bearing navigation/asset URLs (e.g. ?token=).
  if (url.search.length > 0) {
    return
  }
  // Only cache static shell resources; never arbitrary same-origin data.
  if (!/\.(?:js|css|png|svg|ico|webmanifest|woff2?)$/.test(url.pathname)) {
    return
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached !== undefined) {
        return cached
      }
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone()
          void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy))
        }
        return response
      })
    }),
  )
})
