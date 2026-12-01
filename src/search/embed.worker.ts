/* 🔍 Search embeddings with transformers.js in a worker (WASM, so it never competes with WebLLM for the GPU).
   Messages: {id,type:"init",hf,dtype,remoteHost} → {id,result:{ok}}; {id,type:"embed",texts} → {id,result:Float32Array[]};
   {id,type:"dispose"}. */
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

let ex: FeatureExtractionPipeline | null = null;
let cur = "";
let pooling: "mean" | "cls" = "cls";

/** Drop Cache Storage entries for this model that are HTML (SPA shell) — left over from before /models 404s. */
async function purgeHtmlModelCache(hf: string) {
  if (!("caches" in self)) return;
  for (const name of await caches.keys()) {
    if (!/transformers/i.test(name)) continue;
    const cache = await caches.open(name);
    for (const req of await cache.keys()) {
      if (!req.url.includes(hf)) continue;
      const res = await cache.match(req);
      if (!res) continue;
      const ct = res.headers.get("content-type") || "";
      if (/html/i.test(ct)) {
        await cache.delete(req);
        continue;
      }
      try {
        const head = (await res.clone().text()).slice(0, 64);
        if (/^\s*</.test(head)) await cache.delete(req);
      } catch { /* ignore */ }
    }
  }
}

async function loadPipeline(hf: string, dtype: string, remoteHost: string | undefined, id: unknown) {
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  if (remoteHost) env.remoteHost = String(remoteHost).replace(/\/+$/, "") + "/";
  else env.remoteHost = "https://huggingface.co/";
  if (ex) { await ex.dispose(); ex = null; }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const make = pipeline as unknown as (task: string, model: string, opts: Record<string, unknown>) => Promise<any>;
  return (await make("feature-extraction", hf, {
    dtype,
    device: "wasm",
    progress_callback: (p: { status?: string; loaded?: number; total?: number; file?: string }) => {
      if (p.status === "progress") self.postMessage({ id, progress: { kind: "download", file: p.file, loaded: p.loaded, total: p.total } });
    },
  })) as FeatureExtractionPipeline;
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data || {};
  const id = m.id;
  try {
    if (m.type === "init") {
      const key = m.hf + "|" + (m.remoteHost || "") + "|" + (m.pooling || "cls");
      if (!ex || cur !== key) {
        pooling = m.pooling === "mean" ? "mean" : "cls";
        await purgeHtmlModelCache(String(m.hf));
        try {
          ex = await loadPipeline(String(m.hf), String(m.dtype || "q8"), m.remoteHost, id);
        } catch (e) {
          // First attempt often fails if Cache Storage still held SPA HTML as "config.json".
          const msg = String((e as Error)?.message || e);
          if (/<!doctype|Unexpected token\s*['"]</i.test(msg)) {
            await purgeHtmlModelCache(String(m.hf));
            env.useBrowserCache = false;
            try {
              ex = await loadPipeline(String(m.hf), String(m.dtype || "q8"), m.remoteHost, id);
            } finally {
              env.useBrowserCache = true;
            }
          } else {
            throw e;
          }
        }
        cur = key;
      }
      self.postMessage({ id, result: { ok: true } });
    } else if (m.type === "embed") {
      if (!ex) throw new Error("search model not loaded");
      const out = await ex(m.texts as string[], { pooling, normalize: true });
      const dim = out.dims[out.dims.length - 1];
      const data = out.data as Float32Array;
      const rows: Float32Array[] = [];
      for (let i = 0; i < (m.texts as string[]).length; i++) rows.push(data.slice(i * dim, (i + 1) * dim));
      self.postMessage({ id, result: rows });
    } else if (m.type === "dispose") {
      if (ex) { await ex.dispose(); ex = null; cur = ""; }
      self.postMessage({ id, result: { ok: true } });
    }
  } catch (e) {
    self.postMessage({ id, error: { name: (e as Error)?.name || "Error", message: String((e as Error)?.message || e) } });
  }
};
