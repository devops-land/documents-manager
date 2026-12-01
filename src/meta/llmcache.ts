/* ⬇️ WebLLM model download into WebLLM's own Cache Storage (webllm/config, webllm/model, webllm/wasm), without
   loading the model onto the GPU. Files come from your bucket when it has them — the same layout as the original
   server version:
     models/llm/<model_id>/resolve/main/{mlc-chat-config.json, tensor-cache.json | ndarray-cache.json, tokenizer.json, params_shard_N.bin}
     models/llm/libs/<model library>.wasm
   — otherwise from the configured Hugging Face / model-library addresses. Either way each file is stored under the exact
   URL WebLLM asks for (appConfigFor), so WebLLM's hasModelInCache() / CreateWebWorkerMLCEngine find it and never
   download again. Real byte progress goes to the "⬇️ Downloading models…" banner. */
import { hasModelInCache, type AppConfig } from "@mlc-ai/web-llm";
import { hub } from "../lib/hub";
import { s3 } from "../lib/files";
import { isPhone } from "../lib/device";

const MANIFEST = "tensor-cache.json"; // the name WebLLM 0.2.89 looks up (older repos call it ndarray-cache.json)
const base = (u: string) => (u.endsWith("/") ? u : u + "/") + (/\/resolve\/.+\/$/.test(u.endsWith("/") ? u : u + "/") ? "" : "resolve/main/");

type Src = (name: string, lib?: boolean) => Promise<Response | null>;

/** Where to read files from: same-origin bundle, the bucket (if it has this model), or the public addresses. */
async function pickSource(modelId: string, modelUrl: string, libUrl: string): Promise<{ from: string; get: Src }> {
  // Bundled build: /models/llm/<id>/resolve/main/… and /models/llm/libs/<wasm>
  if (typeof location !== "undefined" && modelUrl.includes(location.origin + "/models/llm/")) {
    const dir = modelUrl.endsWith("/") ? modelUrl : modelUrl + "/";
    const localBase = /\/resolve\//.test(dir) ? dir : dir + "resolve/main/";
    const get: Src = async (name, lib) => {
      const r = await fetch(lib ? libUrl : new URL(name, localBase).href);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`bundled ${name}: HTTP ${r.status}`);
      return r;
    };
    try {
      const probe = (await get(MANIFEST)) || (await get("ndarray-cache.json"));
      if (probe) { await probe.body?.cancel().catch(() => {}); return { from: "bundled", get }; }
    } catch { /* fall through to bucket / public */ }
  }
  const c = s3();
  if (c) {
    const dir = `${c.prefix}models/llm/${modelId}/resolve/main/`;
    const libKey = `${c.prefix}models/llm/libs/${libUrl.split("/").pop()}`;
    const get: Src = (name, lib) => c.open(lib ? libKey : dir + name);
    try {
      const probe = (await get(MANIFEST)) || (await get("ndarray-cache.json"));
      if (probe) { await probe.body?.cancel().catch(() => {}); return { from: "bucket", get }; }
    } catch { /* no access / no CORS: use the public addresses */ }
  }
  const get: Src = async (name, lib) => {
    const r = await fetch(lib ? libUrl : new URL(name, modelUrl).href);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`download ${name}: HTTP ${r.status}`);
    return r;
  };
  return { from: "public", get };
}

/** Download every file of a WebLLM model into its caches. Resolves when WebLLM can load it from cache. */
export async function populateLlmCache(modelId: string, cfg: AppConfig, label: string): Promise<void> {
  const rec = cfg.model_list[0];
  const modelUrl = base(rec.model);
  const libUrl = rec.model_lib;
  const src = await pickSource(modelId, modelUrl, libUrl);
  const [cModel, cConfig, cWasm] = await Promise.all([caches.open("webllm/model"), caches.open("webllm/config"), caches.open("webllm/wasm")]);
  const dl = "llm-" + modelId;
  let done = 0, total = 1;
  const report = () => hub.downloadProgress(dl, label, done, Math.max(total, done + 1));
  report();

  const need = async (name: string, lib = false) => { const r = await src.get(name, lib); if (!r) throw new Error(`${name} is missing (${src.from})`); return r; };
  /** stream a response into a cache entry under `url`, counting bytes */
  const store = async (cache: Cache, url: string, r: Response, type: string) => {
    if (await cache.match(url)) { await r.body?.cancel().catch(() => {}); return; }
    const parts: Uint8Array[] = [];
    const rd = r.body!.getReader();
    for (;;) { const { done: end, value } = await rd.read(); if (end) break; parts.push(value); done += value.length; report(); }
    await cache.put(new Request(url), new Response(new Blob(parts as BlobPart[], { type }), { headers: { "content-type": type } }));
  };
  try {
    // small files first
    const manifestRes = (await src.get(MANIFEST)) || (await need("ndarray-cache.json"));
    const manifestText = await manifestRes.text();
    const manifest = JSON.parse(manifestText) as { records: { dataPath: string; nbytes: number }[] };
    const shards = [...new Map(manifest.records.map((r) => [r.dataPath, r.nbytes])).entries()];
    total = shards.reduce((a, [, n]) => a + n, 0) + 10_000_000;
    report();
    const configRes = await need("mlc-chat-config.json");
    const configText = await configRes.text();
    await cConfig.put(new Request(new URL("mlc-chat-config.json", modelUrl).href), new Response(configText, { headers: { "content-type": "application/json" } }));
    const tokFiles = (JSON.parse(configText).tokenizer_files as string[] | undefined) || ["tokenizer.json"];
    const tok = tokFiles.includes("tokenizer.json") ? "tokenizer.json" : tokFiles.includes("tokenizer.model") ? "tokenizer.model" : "tokenizer.json";
    await store(cModel, new URL(tok, modelUrl).href, await need(tok), "application/octet-stream");
    await store(cWasm, libUrl, await need("", true), "application/wasm");
    // the weights, a few at a time (one at a time on phones)
    let next = 0;
    const worker = async () => {
      while (next < shards.length) {
        const [path] = shards[next++];
        await store(cModel, new URL(path, modelUrl).href, await need(path), "application/octet-stream");
      }
    };
    await Promise.all(Array.from({ length: isPhone() ? 1 : 4 }, worker));
    // the manifest last: WebLLM treats the model as cached once it and every shard are there
    await cModel.put(new Request(new URL(MANIFEST, modelUrl).href), new Response(manifestText, { headers: { "content-type": "application/json" } }));
    if (!(await hasModelInCache(modelId, cfg).catch(() => false))) throw new Error("the model is still incomplete after downloading");
  } finally {
    hub.downloadDone(dl);
  }
}
