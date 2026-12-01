/* 🧾 Metadata extraction. One model per field (📝 Title, 📨 From, 📅 Date, 🏷️ Labels), the same on every
   device. Only one model is in memory at a time: switching fields to a different model unloads the previous one,
   and OCR / search models are unloaded first (see lib/hub.ts).

   Runtimes:
   - webllm (Qwen): MLC builds into WebLLM Cache Storage (meta/llmcache.ts)
   - transformers (Granite Nano): ONNX-web via transformers.js (same cache family as search) */
import { CreateWebWorkerMLCEngine, hasModelInCache, prebuiltAppConfig, type AppConfig, type ModelRecord, type WebWorkerMLCEngine } from "@mlc-ai/web-llm";
import { LLM_BY_KEY, type LlmModel } from "../lib/catalog";
import { hub } from "../lib/hub";
import { isPhone, probeGpu } from "../lib/device";
import { getSettings, metaCharBudget, promptFor, setGenerating } from "../lib/settings";
import { populateLlmCache } from "./llmcache";
import type { MetaField } from "../lib/types";
import { guessDateFromText, maxTokensFor, messagesFor, parseDate, parseLabels, parseSender, parseTitle, rawText } from "./prompts";

const PHONE_CTX = 1024, PHONE_PREFILL = 256, DESKTOP_CTX = 2048;

/** Qwen3.5 stop tokens (from WebLLM's own record); the app keeps a short window and no chat history. */
const OVERRIDES: Record<string, Partial<ModelRecord["overrides"]>> = {
  "qwen35-0.8b": { conv_config: { stop_token_ids: [248046, 248044] } } as never,
};

async function pickWebllmId(m: Extract<LlmModel, { runtime: "webllm" }>): Promise<string> {
  const g = await probeGpu();
  if (!g.webgpu) throw new Error("This device has no WebGPU, so the metadata models cannot run here (" + (g.why || "") + ")");
  return !g.f16 && m.f32 ? m.f32 : m.id;
}

/** WebLLM's own record for the model, with download URLs moved to the configured model host / libs URL. */
export function appConfigFor(m: Extract<LlmModel, { runtime: "webllm" }>, id: string): AppConfig {
  const base = prebuiltAppConfig.model_list.find((r) => r.model_id === id);
  if (!base) throw new Error("WebLLM has no prebuilt record for " + id);
  const { huggingFace, webllmLibs } = getSettings().sources;
  const wasm = base.model_lib.split("/").pop()!;
  const host = huggingFace.replace(/\/+$/, "");
  const model = base.model.replace(/^https:\/\/huggingface\.co/, host);
  const lib = webllmLibs.replace(/\/+$/, "") + "/" + wasm;
  const ctx = isPhone() ? { context_window_size: PHONE_CTX, prefill_chunk_size: PHONE_PREFILL } : { context_window_size: DESKTOP_CTX };
  return {
    cacheBackend: "cache", // Cache Storage webllm/model|config|wasm (filled by meta/llmcache.ts)
    model_list: [{ ...base, model, model_lib: lib, low_resource_required: true, overrides: { ...(base.overrides || {}), ...(OVERRIDES[m.key] || {}), ...ctx } }],
  };
}

type Runtime = "webllm" | "transformers";
let runtime: Runtime | null = null;
let engine: WebWorkerMLCEngine | null = null;
let worker: Worker | null = null;
let loadedKey = "";
let idleT: ReturnType<typeof setTimeout> | undefined;
let chain: Promise<unknown> = Promise.resolve();
let abortLoad: ((e: Error) => void) | null = null;
let tfSeq = 0;
let tfBytes = 0;
const tfPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; dl?: string; files?: Map<string, number> }>();
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

async function unload() {
  clearTimeout(idleT);
  const e = engine, w = worker, rt = runtime;
  engine = null; worker = null; loadedKey = ""; runtime = null;
  abortLoad?.(new Error("the metadata model was unloaded while loading")); abortLoad = null;
  if (rt === "transformers") {
    for (const p of tfPending.values()) { if (p.dl) hub.downloadDone(p.dl); p.reject(new Error("metadata model unloaded")); }
    tfPending.clear();
  }
  try { await within(e?.unload() ?? Promise.resolve(), 3000); } catch { /* ignore */ }
  try { w?.terminate(); } catch { /* ignore */ }
  hub.setUnloaded("meta");
}

/* one download per model, shared by the startup download and a document that needs the model now */
const filling = new Map<string, Promise<void>>();
function fillCache(id: string, cfg: AppConfig, name: string): Promise<void> {
  let p = filling.get(id);
  if (!p) { p = populateLlmCache(id, cfg, name).finally(() => filling.delete(id)); filling.set(id, p); }
  return p;
}
hub.register("meta", unload);

function failTf(msg: string) {
  try { worker?.terminate(); } catch { /* ignore */ }
  worker = null; loadedKey = ""; runtime = null;
  for (const p of tfPending.values()) { if (p.dl) hub.downloadDone(p.dl); p.reject(new Error(msg)); }
  tfPending.clear();
  hub.setUnloaded("meta");
}

function tfCall<T>(msg: Record<string, unknown>, dl?: { id: string; name: string }): Promise<T> {
  if (!worker || runtime !== "transformers") throw new Error("metadata transformers worker not ready");
  const id = ++tfSeq;
  return new Promise<T>((resolve, reject) => {
    tfPending.set(id, { resolve: resolve as (v: unknown) => void, reject, dl: dl?.id });
    worker!.postMessage({ id, ...msg });
  });
}

function ensureTfWorker() {
  if (worker && runtime === "transformers") return;
  const w = new Worker(new URL("./gen.worker.ts", import.meta.url), { type: "module" });
  worker = w;
  runtime = "transformers";
  w.onmessage = (ev) => {
    const m = ev.data || {};
    const p = tfPending.get(m.id);
    if (!p) return;
    if (m.progress) {
      if (p.dl && m.progress.loaded != null) {
        const f = (p.files ||= new Map<string, number>());
        f.set(String(m.progress.file || ""), Number(m.progress.loaded) || 0);
        let l = 0; for (const v of f.values()) l += v;
        const t = Math.max(tfBytes, Number(m.progress.total) || 0, l + 1);
        hub.downloadProgress(p.dl, LLM_BY_KEY[loadedKey]?.name || "metadata model", l, t);
      }
      return;
    }
    tfPending.delete(m.id);
    if (p.dl) hub.downloadDone(p.dl);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
  };
  w.onerror = (ev) => { ev.preventDefault?.(); failTf("The metadata model stopped (" + (ev.message || "worker error, maybe out of memory") + ")."); };
  w.onmessageerror = () => failTf("The metadata model sent a message that could not be read.");
}

async function loadTransformers(m: Extract<LlmModel, { runtime: "transformers" }>): Promise<void> {
  if (runtime === "transformers" && loadedKey === m.key && worker) return;
  if (engine || worker) await unload();
  await hub.makeRoom("meta");
  const g = await probeGpu();
  const device = g.webgpu ? "webgpu" : "wasm";
  hub.setLoaded("meta", m.key, m.name, "loading");
  loadedKey = m.key; // so progress can resolve the name
  tfBytes = m.bytes;
  ensureTfWorker();
  try {
    const remoteHost = getSettings().sources.huggingFace;
    if (typeof caches !== "undefined") {
      for (const name of await caches.keys()) {
        if (!/transformers/i.test(name)) continue;
        const c = await caches.open(name);
        for (const req of await c.keys()) {
          if (!req.url.includes(m.hf)) continue;
          const res = await c.match(req);
          if (!res) continue;
          const ct = res.headers.get("content-type") || "";
          if (/html/i.test(ct)) { await c.delete(req); continue; }
          try {
            if (/^\s*</.test((await res.clone().text()).slice(0, 64))) await c.delete(req);
          } catch { /* ignore */ }
        }
      }
    }
    await tfCall({ type: "init", hf: m.hf, dtype: m.dtype, device, remoteHost }, { id: "llm-load-" + m.key, name: m.name });
  } catch (e) {
    await unload();
    throw e;
  }
  loadedKey = m.key;
  runtime = "transformers";
  hub.setLoaded("meta", m.key, m.name, "ready");
}

async function loadWebllm(m: Extract<LlmModel, { runtime: "webllm" }>): Promise<WebWorkerMLCEngine> {
  if (runtime === "webllm" && engine && loadedKey === m.key) return engine;
  if (engine || worker) await unload();
  await hub.makeRoom("meta");
  const id = await pickWebllmId(m);
  const cfg = appConfigFor(m, id);
  let cached = await hasModelInCache(id, cfg).catch(() => false);
  if (!cached) {
    try { await fillCache(id, cfg, m.name); cached = true; } catch (e) { console.warn("model download, letting WebLLM fetch it:", e); }
  }
  const dlId = "llm-load-" + m.key;
  hub.setLoaded("meta", m.key, m.name, "loading");
  const w = new Worker(new URL("./llm.worker.ts", import.meta.url), { type: "module" });
  worker = w;
  runtime = "webllm";
  try {
    const aborted = new Promise<never>((_, rej) => { abortLoad = rej; });
    w.onerror = (ev) => abortLoad?.(new Error("The metadata model stopped (" + (ev.message || "worker error, maybe out of memory") + ")."));
    engine = await Promise.race([CreateWebWorkerMLCEngine(w, id, {
      appConfig: cfg,
      initProgressCallback: (r) => {
        if (!cached && r.progress < 1 && /fetch|download/i.test(r.text)) hub.downloadProgress(dlId, m.name, Math.round(r.progress * 1000), 1000);
        else hub.downloadDone(dlId);
      },
    }), aborted]);
    abortLoad = null;
  } catch (e) {
    abortLoad = null;
    hub.downloadDone(dlId);
    await unload();
    throw e;
  }
  hub.downloadDone(dlId);
  loadedKey = m.key;
  hub.setLoaded("meta", m.key, m.name, "ready");
  return engine;
}

async function load(key: string): Promise<LlmModel> {
  const m = LLM_BY_KEY[key];
  if (!m) throw new Error("unknown model " + key);
  if (isPhone() && m.desktopOnly) throw new Error(m.name + " is too big for a phone. Pick a smaller model in ⚙️ Settings → 🧾 Metadata.");
  if (m.runtime === "transformers") {
    await loadTransformers(m);
    return m;
  }
  await loadWebllm(m);
  return m;
}

export interface FieldResult {
  title?: string;
  sender?: string;
  date?: string;
  labels?: string[];
  model: string;
}

async function complete(m: LlmModel, field: MetaField, messages: { role: "user"; content: string }[], temp: number): Promise<string> {
  if (m.runtime === "transformers") {
    return await tfCall<string>({
      type: "generate",
      messages,
      max_new_tokens: maxTokensFor(field),
      temperature: temp,
      top_p: temp > 0 ? 0.9 : 1,
    });
  }
  const eng = engine;
  if (!eng) throw new Error("metadata model not loaded");
  const r = await eng.chat.completions.create({
    messages,
    temperature: temp,
    top_p: temp > 0 ? 0.9 : 1,
    max_tokens: maxTokensFor(field),
    ...( /qwen3/i.test(m.key) ? { extra_body: { enable_thinking: false } } : {}),
  });
  return r.choices[0]?.message?.content || "";
}

/** Generate one field from THIS document's first N pages. Runs one at a time. */
export function generateField(field: MetaField, pages: string[], avoid?: string[]): Promise<FieldResult> {
  const job = chain.then(async () => {
    clearTimeout(idleT);
    const s = getSettings();
    const key = s.metaModels[field];
    const m = await load(key);
    const metaPages = pages.slice(0, s.metaPages);
    const text = rawText(metaPages, metaCharBudget());
    const recipients = s.recipientNames.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    const temp = avoid?.length ? 0.7 : 0;
    setGenerating(true, key);
    let out = "";
    try {
      // when the prompt does not fit the context window — the 🏷️ labels prompt also lists every label —
      // try again with 60 %, then 35 % of the document text
      for (let i = 0; ; i++) {
        const t = i === 0 ? text : text.slice(0, Math.floor(text.length * (i === 1 ? 0.6 : 0.35)));
        const messages = messagesFor(field, { prompt: promptFor(field), pages: metaPages, text: t, labels: s.labels, recipients, avoid });
        try {
          out = await complete(m, field, messages, temp);
          if (s.debug) console.debug("[meta]", field, key, JSON.stringify(out).slice(0, 240));
          break;
        } catch (e) {
          if (i >= 2 || !/context window|ContextWindowSizeExceeded|prompt tokens/i.test(String((e as Error)?.message || e))) throw e;
          try { await within(engine?.resetChat() ?? Promise.resolve(), 3000); } catch { /* ignore */ }
        }
      }
    } catch (e) {
      if (/device (was )?lost|out of memory|OOM|GPUDevice/i.test(String((e as Error)?.message))) await unload();
      throw e;
    } finally {
      setGenerating(false);
      try { await within(engine?.resetChat() ?? Promise.resolve(), 3000); } catch { /* ignore */ }
    }
    idleT = setTimeout(() => void unload(), hub.idleMs());
    const res: FieldResult = { model: key };
    if (field === "title") res.title = parseTitle(out);
    else if (field === "from") res.sender = parseSender(out, recipients);
    else if (field === "date") res.date = parseDate(out) || guessDateFromText(text);
    else res.labels = parseLabels(out, s.labels);
    return res;
  });
  chain = job.catch(() => undefined);
  return job;
}

async function transformersCached(m: Extract<LlmModel, { runtime: "transformers" }>): Promise<boolean> {
  if (!("caches" in self)) return false;
  try {
    const keys = await caches.open("transformers-cache").then((c) => c.keys());
    return keys.some((r) => r.url.includes(m.hf) && /\.onnx(_data)?(_\d+)?$/.test(r.url));
  } catch {
    return false;
  }
}

/** For the 🧠 Models card: is this metadata model already on the device? */
export async function llmCached(key: string): Promise<boolean> {
  const m = LLM_BY_KEY[key];
  if (!m) return false;
  if (m.runtime === "transformers") return transformersCached(m);
  try {
    const id = await pickWebllmId(m);
    return await hasModelInCache(id, appConfigFor(m, id));
  } catch {
    return false;
  }
}

/** Download a metadata model ahead of time — files only into cache when possible; transformers warms via init. */
export async function prefetchLlm(key: string): Promise<void> {
  const m = LLM_BY_KEY[key];
  if (!m) return;
  if (isPhone() && m.desktopOnly) return;
  if (m.runtime === "transformers") {
    if (await transformersCached(m)) return;
    await loadTransformers(m);
    await unload();
    return;
  }
  const id = await pickWebllmId(m);
  const cfg = appConfigFor(m, id);
  if (await hasModelInCache(id, cfg).catch(() => false)) return;
  await fillCache(id, cfg, m.name);
}

export const unloadLlm = unload;
