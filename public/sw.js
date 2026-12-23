// CinemaBox Library web app (3.31.0; network-first site files 3.33.0): pages and data from the network first,
// the last copy when offline; the site files from the cache, refreshed in the
// background.
const CACHE = "cbx-site-3.49.0";
const SHELL = ["/", "/site.css", "/site.js", "/home.css", "/detail.css", "/title.css", "/logo.png", "/mylist", "/calendar", "/more"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("cbx-site-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const asset = /\.(css|js|png|svg|webmanifest)$/.test(url.pathname) && !url.pathname.startsWith("/catalog/");
  if (asset) {
    // Network first (a new design never meets an old style sheet); the
    // cached copy offline.
    e.respondWith(caches.open(CACHE).then((c) => fetch(req)
      .then((res) => { if (res.ok) c.put(req, res.clone()); return res; })
      .catch(() => c.match(req))));
    return;
  }
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && (req.mode === "navigate" || url.pathname.startsWith("/api/") || url.pathname.startsWith("/catalog/"))) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(req).then((hit) => hit || caches.match("/"))));
});
