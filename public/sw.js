/* Service worker: makes the app installable and usable offline.
   - App files (same origin): network first, cached copy when offline.
   - /models/*: network only — never cache (SPA HTML must not be stored as weights).
   - Model files already in the "dm-models" cache: served from the cache (no second download).
   - Everything else (S3 requests, first model downloads): straight to the network, never cached here. */
const SHELL = "dm-shell-v2";
const MODELS = "dm-models";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  const keep = new Set([SHELL, MODELS]);
  await Promise.all((await caches.keys()).filter((k) => !keep.has(k) && /^dm-shell/.test(k)).map((k) => caches.delete(k)));
  await self.clients.claim();
})()));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Bundled AI weights: never put in the app-shell cache (HTML 200s used to poison this).
  if (url.origin === self.location.origin && url.pathname.startsWith("/models/")) {
    e.respondWith(fetch(req));
    return;
  }

  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      try {
        const res = await fetch(req);
        const ct = res.headers.get("content-type") || "";
        if (res.ok && !/html/i.test(ct)) cache.put(req, res.clone());
        else if (res.ok && req.mode === "navigate") cache.put(req, res.clone());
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
