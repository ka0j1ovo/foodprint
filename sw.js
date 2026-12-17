/* foodprint 的 Service Worker
   - 页面和 data/*.js 走网络优先（改了能马上看到），断网用缓存
   - 图片走缓存优先（同一张看第二次不再下载）
   - 只处理同源请求，OSM 瓦片之类的跨域资源不碰 */
const VERSION = "foodprint-v1";
const SHELL = [
  "./",
  "./index.html",
  "./assets/css/map.css",
  "./assets/js/app.js",
  "./assets/vendor/leaflet/leaflet.js",
  "./assets/vendor/leaflet/leaflet.css",
  "./assets/vendor/leaflet/images/marker-icon.png",
  "./assets/fonts/SourceSerif4-Regular.otf.woff2",
  "./data/china.js",
  "./data/places.js",
  "./manifest.webmanifest",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.indexOf("foodprint-") === 0 && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function isFreshFirst(url, request) {
  if (request.mode === "navigate") return true;
  if (url.pathname.endsWith("/") || url.pathname.endsWith("index.html")) return true;
  if (url.pathname.indexOf("/data/") !== -1) return true;
  if (url.pathname.endsWith(".js") || url.pathname.endsWith(".css")) return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.destination === "image") {
    event.respondWith(
      caches.open(VERSION).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        try {
          const response = await fetch(request);
          if (response && response.ok) cache.put(request, response.clone());
          return response;
        } catch (error) {
          return hit || Response.error();
        }
      })
    );
    return;
  }

  if (isFreshFirst(url, request)) {
    event.respondWith(
      caches.open(VERSION).then(async (cache) => {
        const hit = await cache.match(request);
        try {
          const response = await fetch(request);
          if (response && response.ok) cache.put(request, response.clone());
          return response;
        } catch (error) {
          return hit || Response.error();
        }
      })
    );
    return;
  }

  event.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const hit = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => hit || Response.error());
      return hit || network;
    })
  );
});
