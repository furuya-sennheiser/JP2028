// 安裝時把整個 App 存進手機，之後一律從手機讀取，不依賴網路或伺服器。
// VERSION 由 `node tools/stamp.mjs` 依檔案內容產生，不要手動改。
const VERSION = '8a26413f91';
const CACHE = `shell-${VERSION}`;
const ASSETS = [
  './',
  'manifest.webmanifest',
  'css/app.css',
  'js/app.js',
  'js/dom.js',
  'js/image.js',
  'js/mymap.js',
  'js/pack.js',
  'js/store.js',
  'js/trip.js',
  'js/viewer.js',
  'js/zip.js',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('shell-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'update') self.skipWaiting();
  if (e.data === 'version') e.ports[0]?.postMessage(VERSION);
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true });
    return hit || fetch(request);
  })());
});
