/*
  오늘의 필름 일기 — 서비스 워커 (앱 껍데기 오프라인 캐시)

  GitHub Pages 하위 경로(/film-diary/)에서도 동작하도록 scope 기준 상대 경로만 씁니다.
  - 같은 사이트(scope 안)의 정적 파일: 캐시 먼저 → 뒤에서 최신 파일로 갱신
  - 페이지 이동(navigate): 네트워크 먼저 → 오프라인이면 캐시된 index.html
  - 다른 사이트(날씨 API, 글꼴 CDN 등)와 POST 요청: 건드리지 않음
*/

const CACHE_NAME = 'film-diary-shell-v6';
const SCOPE = new URL(self.registration.scope);
const INDEX_URL = new URL('./index.html', SCOPE).href;

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './api.js',
  './draft.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith('film-diary-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // scope 밖(다른 사이트·다른 앱 경로·글꼴 CDN·날씨 API)은 그대로 지나가게 둔다
  if (url.origin !== SCOPE.origin || !url.pathname.startsWith(SCOPE.pathname)) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(INDEX_URL, fresh.clone());
        }
        return fresh;
      } catch (err) {
        const cache = await caches.open(CACHE_NAME);
        const cached = (await cache.match(INDEX_URL)) || (await cache.match(SCOPE.href));
        return cached || Response.error();
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req)
      .then((res) => {
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      })
      .catch(() => null);
    if (cached) return cached;
    const fromNetwork = await network;
    return fromNetwork || Response.error();
  })());
});
