/* Service worker: makes the app installable and usable offline.
   - App files (same origin): network first, cached copy when offline.
   - Model files already in the "dm-models" cache: served from the cache (no second download).
   - Everything else (S3 requests, first model downloads): straight to the network, never cached here. */
const SHELL = "dm-shell-v1";
const MODELS = "dm-models";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      } catch (err) {
        const hit = (await cache.match(req)) || (req.mode === "navigate" ? await cache.match("/") : undefined);
        if (hit) return hit;
        throw err;
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const hit = await (await caches.open(MODELS)).match(req.url);
    return hit || fetch(req);
  })());
});
