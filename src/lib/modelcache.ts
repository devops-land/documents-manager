/* ⬇️ Model files (OCR models) in the browser's Cache Storage ("dm-models").
   Downloads run ONE file at a time and stream straight into the cache (no extra copies in memory — holding big
   models two or three times while saving them used to crash iPhone Safari). The service worker (public/sw.js)
   answers later requests for these URLs from the same cache, so engines that fetch files themselves
   (PaddleOCR-VL) also work offline after the first download. */
import { hub } from "./hub";

export const MODEL_CACHE = "dm-models";

export interface ModelFile {
  url: string;
  bytes?: number;
}

let chain: Promise<unknown> = Promise.resolve();

export async function isCached(url: string): Promise<boolean> {
  try { return !!(await (await caches.open(MODEL_CACHE)).match(url)); } catch { return false; }
}

/** Make sure every file is cached. `id`/`label` name the group in the "⬇️ Downloading models… 42%" banner. */
export function ensureFiles(id: string, label: string, files: ModelFile[]): Promise<void> {
  const job = chain.then(async () => {
    const cache = await caches.open(MODEL_CACHE);
    const missing: ModelFile[] = [];
    for (const f of files) if (!(await cache.match(f.url))) missing.push(f);
    if (!missing.length) return;
    if (navigator.storage?.estimate) {
      const need = missing.reduce((a, f) => a + (f.bytes || 0), 0);
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      if (quota && quota - usage < need * 1.1) throw new Error(`Not enough storage for ${label}: needs about ${Math.round(need / 1e6)} MB, ${Math.round((quota - usage) / 1e6)} MB free.`);
    }
    try { await navigator.storage?.persist?.(); } catch { /* optional */ }
    const total = missing.reduce((a, f) => a + (f.bytes || 0), 0);
    let done = 0;
    hub.downloadProgress(id, label, 0, total);
    try {
      for (const f of missing) {
        const r = await fetch(f.url);
        if (!r.ok || !r.body) throw new Error(`${label}: HTTP ${r.status} for ${f.url}`);
        let seen = 0;
        const counted = r.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, ctl) {
            seen += chunk.byteLength;
            hub.downloadProgress(id, label, done + seen, Math.max(total, done + seen));
            ctl.enqueue(chunk);
          },
        }));
        await cache.put(f.url, new Response(counted, { headers: { "content-type": r.headers.get("content-type") || "application/octet-stream" } }));
        done += f.bytes || seen;
      }
    } finally {
      hub.downloadDone(id);
    }
  });
  chain = job.catch(() => undefined);
  return job;
}

export async function cachedBytes(url: string): Promise<ArrayBuffer> {
  const hit = await (await caches.open(MODEL_CACHE)).match(url);
  if (hit) return hit.arrayBuffer();
  // Same-origin bundled models (/models/…) may not be in Cache Storage yet — fetch once.
  if (url.startsWith(location.origin + "/models/")) {
    const r = await fetch(url);
    if (!r.ok) throw new Error("bundled model missing: " + url);
    const buf = await r.arrayBuffer();
    try {
      await (await caches.open(MODEL_CACHE)).put(url, new Response(buf.slice(0), { headers: { "content-type": r.headers.get("content-type") || "application/octet-stream" } }));
    } catch { /* quota / private mode */ }
    return buf;
  }
  throw new Error("not downloaded: " + url);
}

export async function deleteCached(urls: string[]) {
  const cache = await caches.open(MODEL_CACHE);
  for (const u of urls) await cache.delete(u);
}
