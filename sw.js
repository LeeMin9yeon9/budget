// 앱 화면 파일을 캐시해 빠르게 열리게 합니다. 항상 최신 파일을 먼저 시도하고(network-first),
// 인터넷이 끊겼을 때만 캐시를 씁니다. 그래서 파일을 고치면 바로 반영됩니다.
const CACHE = "budget-v10";
const ASSETS = [
  "./", "./index.html", "./style.css", "./app.js", "./firebase-config.js",
  "./manifest.json", "./icons/icon-192.png", "./icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    // cache: "no-cache" → 브라우저에 남은 옛 파일 대신 항상 서버에 최신 여부를 확인
    fetch(e.request.url, { cache: "no-cache" })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
