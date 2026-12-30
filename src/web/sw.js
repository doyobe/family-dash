// Keeps the app itself on the device, so it opens without the hub. Household data is not kept here: see offline.ts.
// The build fills in the two values below. A new build has a new version, which makes devices fetch it.
const VERSION = '__VERSION__'
const FILES = ['__FILES__']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(FILES.map((path) => new Request(path, { cache: 'reload' })))).then(() => self.skipWaiting()))
})
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n)))).then(() => self.clients.claim()))
})
self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) return
  const path = request.mode === 'navigate' && !/\.\w+$/.test(url.pathname) ? '/' : url.pathname
  event.respondWith(caches.open(VERSION).then((cache) => cache.match(path)).then((found) => found ?? fetch(request)))
})
