// Caches the app's own files so it opens offline. API responses are never cached,
// because they are private to the signed-in user.
const CACHE_NAME = "ecowatt-shell-v3";
const SHELL = [
  "/",
  "/style.css",
  "/manifest.json",
  "/fonts/space-grotesk.woff2",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/js/theme.js",
  "/js/app.js",
  "/js/api.js",
  "/js/ui.js",
  "/js/charts.js",
  "/js/notify.js",
  "/js/views/welcome.js",
  "/js/views/dashboard.js",
  "/js/views/appliances.js",
  "/js/views/usage.js",
  "/js/views/forecast.js",
  "/js/views/reports.js",
  "/js/views/alerts.js",
  "/js/views/settings.js"
];

self.addEventListener("install", event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL)));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  const path = url.pathname === "/index.html" ? "/" : url.pathname;
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !SHELL.includes(path)) return;

  // Network first, so a new release is picked up at once; the cache is for offline use.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(event.request);
      if (response.ok) event.waitUntil(cache.put(path, response.clone()));
      return response;
    } catch (err) {
      const cached = await cache.match(path);
      if (cached) return cached;
      throw err;
    }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window" });
    return open ? open.focus() : self.clients.openWindow("/#/alerts");
  })());
});
