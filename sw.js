// 배포 시 GitHub Actions가 고유 버전(__DEPLOY_VERSION__)을 자동 주입하여
// 기존에 공유된 모든 링크에서도 새 디자인·새 주차장 데이터가 즉시 반영됩니다.
const DEPLOY_VERSION = '__DEPLOY_VERSION__';
const CACHE_NAME = `grovit-parking-${DEPLOY_VERSION}`;
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  './src/styles.css',
  './src/app.js',
  './src/calculator.js',
  './src/recommender.js',
  './data/parking-lots.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(
        CORE_ASSETS.map((asset) =>
          fetch(asset, { cache: 'no-cache' })
            .then((resp) => (resp.ok ? cache.put(asset, resp) : null))
            .catch(() => null),
        ),
      ))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function getNormalizedCacheKey(request) {
  const url = new URL(request.url);
  // 딥링크(?dest=...)나 캐시버스터(?v=..., ?t=...)가 붙어 있어도
  // 오프라인 폴백용 캐시는 정규화된 경로로 일관되게 보관
  if (request.mode === 'navigate') {
    return new URL('./index.html', self.location.href).href;
  }
  url.search = '';
  return url.href;
}

// 온라인: 항상 서버에서 최신 코드·데이터를 재검증(cache: 'no-cache')해 기존 링크도 즉시 최신 반영
// 오프라인(지하주차장 등): 마지막으로 저장된 캐시에서 즉시 응답
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  const cacheKey = getNormalizedCacheKey(event.request);

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkResp) => {
        if (networkResp && networkResp.status === 200) {
          const clone = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
        }
        return networkResp;
      })
      .catch(async () => {
        const cached = await caches.match(cacheKey);
        if (cached) return cached;
        return caches.match(event.request, { ignoreSearch: true });
      }),
  );
});
