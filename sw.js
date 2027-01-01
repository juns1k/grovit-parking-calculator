// 배포 시 GitHub Actions가 커밋 SHA 기반 고유 버전(__DEPLOY_VERSION__)을 자동 주입합니다.
// - 같은 배포 버전 재방문: ?v= 버전 일치 시 즉시 캐시 응답(0ms)
// - 새 배포 / 신규 블로그 글 추가: index.html이 새 ?v= 버전으로 즉시 갱신되어 기존 링크도 바로 최신화
const DEPLOY_VERSION = '__DEPLOY_VERSION__';
const CACHE_NAME = `grovit-parking-${DEPLOY_VERSION}`;
const HAS_STAMPED_VERSION = !DEPLOY_VERSION.startsWith('__');
const VER_QS = HAS_STAMPED_VERSION ? `?v=${DEPLOY_VERSION}` : '';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  `./src/styles.css${VER_QS}`,
  `./src/app.js${VER_QS}`,
  './src/calculator.js',
  './src/recommender.js',
  `./data/parking-lots.json${VER_QS}`,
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

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  // 1) 버전 쿼리(?v=현재버전)가 붙은 불변 에셋(CSS/JS/JSON):
  //    재방문 시 캐시에서 즉시 응답(초고속), 명시적 재검증(no-cache) 요청은 서버 확인
  if (HAS_STAMPED_VERSION && reqUrl.searchParams.get('v') === DEPLOY_VERSION && event.request.cache !== 'no-cache') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const netResp = await fetch(event.request);
        if (netResp && netResp.status === 200) {
          cache.put(event.request, netResp.clone());
        }
        return netResp;
      }),
    );
    return;
  }

  // 2) HTML 네비게이션 및 무버전 모듈:
  //    온라인에서는 서버 재검증(cache: 'no-cache')으로 새 배포 즉시 반영, 오프라인 시 캐시 폴백
  const fallbackKey = event.request.mode === 'navigate'
    ? new URL('./index.html', self.location.href).href
    : event.request;

  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((networkResp) => {
        if (networkResp && networkResp.status === 200) {
          const clone = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(fallbackKey, clone));
        }
        return networkResp;
      })
      .catch(async () => {
        const cached = await caches.match(fallbackKey);
        if (cached) return cached;
        return caches.match(event.request, { ignoreSearch: true });
      }),
  );
});
