// Keeps the app working with a weak or missing connection.
const CACHE = "wanderquest-v3-21";
const OFFLINE = "wanderquest-offline"; // cities saved for offline (kept across updates)
const SHELL = ["./", "index.html", "styles.css", "app.js", "data.js", "vendor/supabase.js", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", "countries.geo.json", "catalog.js", "manifest.json", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== OFFLINE).map(k => caches.delete(k)))) /* old app caches, and the removed photo finder's model ("transformers-cache") */.then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // App files: use the network when online so updates show up, fall back to cache offline.
    // "no-cache" asks GitHub whether the file changed, so updates show up on the next visit.
    e.respondWith(fetch(req.url, { cache: "no-cache", credentials: "same-origin" }).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match("index.html"))));
  } else if (/images\.unsplash\.com|upload\.wikimedia\.org|fonts\.(googleapis|gstatic)\.com/.test(url.host)) {
    // Landmark photos and fonts: cache after first view.
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
      return res;
    })));
  }
});
