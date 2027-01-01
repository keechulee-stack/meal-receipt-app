// 앱 파일을 휴대폰에 보관해서 인터넷이 약해도 열리게 하는 서비스 워커.
// 파일을 고치면 VERSION 숫자를 올려야 휴대폰이 새 버전을 받는다.
const VERSION = 'v38';
const FILES = [
  './', 'index.html', 'config.js', 'style.css', 'db.js', 'scan.js', 'ocr.js', 'multiscan.js', 'report.js', 'camera.js', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 인터넷이 되면 최신 파일, 안 되면 보관해 둔 파일
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // 우리 앱 파일은 브라우저 캐시(최대 10분)를 건너뛰고 항상 서버에서 새로 받는다.
  // 안 그러면 새 화면(index.html)과 옛날 app.js가 섞여 버튼이 안 눌리는 일이 생긴다.
  const req = url.origin === self.location.origin ? fetch(url.href, { cache: 'no-cache' }) : fetch(e.request);
  e.respondWith(
    req
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
