/* Offline support. Small page files: network first (so updates arrive), cached copy when offline.
   Large files (models, engine, fonts, pictures): cached once, then served from the device. */
const CACHE = "cxr-reader-v1";
const SHELL = ["./", "index.html", "style.css", "core.js", "report.js", "app.js", "manifest.webmanifest", "version.json",
  "vendor/pako_inflate.min.js", "vendor/UPNG.js", "vendor/ort.wasm.min.js", "vendor/jspdf.umd.min.js",
  "vendor/ort-wasm-simd-threaded.wasm", "vendor/ort-wasm-simd-threaded.mjs",
  "fonts/caveat-latin-500-normal.woff2", "fonts/caveat-latin-700-normal.woff2", "fonts/libre-franklin-latin-400-normal.woff2",
  "fonts/libre-franklin-latin-500-normal.woff2", "fonts/libre-franklin-latin-600-normal.woff2",
  "fonts/playfair-display-latin-700-normal.woff2", "fonts/playfair-display-latin-900-normal.woff2",
  "fonts/playfair-display-latin-700-italic.woff2", "fonts/playfair-display-latin-900-italic.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];
const NETWORK_FIRST = /\/(index\.html|style\.css|core\.js|report\.js|app\.js|version\.json|manifest\.webmanifest)?(\?.*)?$/;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const url = new URL(req.url);
  if (url.pathname.includes("/data/")) return;            // model parts: stored by the app itself
  if (NETWORK_FIRST.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
        const res = await fetch(req, { signal: ctl.signal, cache: "no-store" }); clearTimeout(t);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch (err) {
        return (await cache.match(req, { ignoreSearch: url.pathname.endsWith("version.json") })) || (await cache.match("index.html")) || Response.error();
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.status === 200) cache.put(req, res.clone());
    return res;
  })());
});
