/* 🧾 Metadata extraction with WebLLM. One model per field (📝 Title, 📨 From, 📅 Date, 🏷️ Labels), the same on every
   device. Only one model is in memory at a time: switching fields to a different model unloads the previous one,
   and OCR / search models are unloaded first (see lib/hub.ts). Model files download from your bucket when it has them
   (models/llm/…, like the original server version), else from Hugging Face (or your mirror), straight into WebLLM's
   Cache Storage (meta/llmcache.ts) — downloading never puts the model on the GPU. */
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

async function pickId(m: LlmModel): Promise<string> {
  const g = await probeGpu();
  if (!g.webgpu) throw new Error("This device has no WebGPU, so the metadata models cannot run here (" + (g.why || "") + ")");
  return !g.f16 && m.f32 ? m.f32 : m.id;
}

/** WebLLM's own record for the model, with download URLs moved to the configured sources (or same-origin when bundled). */
export function appConfigFor(m: LlmModel, id: string): AppConfig {
  const base = prebuiltAppConfig.model_list.find((r) => r.model_id === id);
  if (!base) throw new Error("WebLLM has no prebuilt record for " + id);
  const { huggingFace, webllmLibs } = getSettings().sources;
  const wasm = base.model_lib.split("/").pop()!;
  // Bundled q4f16 builds are served from /models/llm/; f32 fallbacks still use the configured mirrors.
  const useBundled = !!m.bundled && id === m.id && typeof location !== "undefined";
  const model = useBundled
    ? new URL(`/models/llm/${id}`, location.origin).href
    : base.model.replace(/^https:\/\/huggingface\.co/, huggingFace.replace(/\/+$/, ""));
  const lib = useBundled
    ? new URL(`/models/llm/libs/${wasm}`, location.origin).href
    : webllmLibs.replace(/\/+$/, "") + "/" + wasm;
  const ctx = isPhone() ? { context_window_size: PHONE_CTX, prefill_chunk_size: PHONE_PREFILL } : { context_window_size: DESKTOP_CTX };
  return {
    cacheBackend: "cache", // Cache Storage webllm/model|config|wasm (filled by meta/llmcache.ts)
    model_list: [{ ...base, model, model_lib: lib, low_resource_required: true, overrides: { ...(base.overrides || {}), ...(OVERRIDES[m.key] || {}), ...ctx } }],
  };
}

let engine: WebWorkerMLCEngine | null = null;
let worker: Worker | null = null;
let loadedKey = "";
let idleT: ReturnType<typeof setTimeout> | undefined;
let chain: Promise<unknown> = Promise.resolve();
let abortLoad: ((e: Error) => void) | null = null;
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);

async function unload() {
  clearTimeout(idleT);
  const e = engine, w = worker;
  engine = null; worker = null; loadedKey = "";
  abortLoad?.(new Error("the metadata model was unloaded while loading")); abortLoad = null;
  // a busy or broken worker may never answer unload(): never wait more than a moment, then end it anyway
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

async function load(key: string): Promise<WebWorkerMLCEngine> {
  if (engine && loadedKey === key) return engine;
  const m = LLM_BY_KEY[key];
  if (!m) throw new Error("unknown model " + key);
  if (isPhone() && m.desktopOnly) throw new Error(m.name + " is too big for a phone. Pick a smaller model in ⚙️ Settings → 🧾 Metadata.");
  if (engine) await unload();
  await hub.makeRoom("meta");
  const id = await pickId(m);
  const cfg = appConfigFor(m, id);
  let cached = await hasModelInCache(id, cfg).catch(() => false);
  if (!cached) {
    // download first (bucket, else Hugging Face) with real progress; WebLLM then only reads its cache
    try { await fillCache(id, cfg, m.name); cached = true; } catch (e) { console.warn("model download, letting WebLLM fetch it:", e); }
  }
  const dlId = "llm-load-" + key;
  hub.setLoaded("meta", key, m.name, "loading");
  const w = new Worker(new URL("./llm.worker.ts", import.meta.url), { type: "module" });
  worker = w;
  try {
    const aborted = new Promise<never>((_, rej) => { abortLoad = rej; });
    w.onerror = (ev) => abortLoad?.(new Error("The metadata model stopped (" + (ev.message || "worker error, maybe out of memory") + ")."));
    engine = await Promise.race([CreateWebWorkerMLCEngine(w, id, {
      appConfig: cfg,
      initProgressCallback: (r) => {
        // "Fetching param cache[3/29]: 120MB fetched…" = downloading; "Loading model from cache[…]" = into memory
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
  loadedKey = key;
  hub.setLoaded("meta", key, m.name, "ready");
  return engine;
}

export interface FieldResult {
  title?: string;
  sender?: string;
  date?: string;
  labels?: string[];
  model: string;
}

/** Generate one field from THIS document's first N pages. Runs one at a time. */
export function generateField(field: MetaField, pages: string[], avoid?: string[]): Promise<FieldResult> {
  const job = chain.then(async () => {
    clearTimeout(idleT);
    const s = getSettings();
    const key = s.metaModels[field];
    const eng = await load(key);
    const metaPages = pages.slice(0, s.metaPages);
    const text = rawText(metaPages, metaCharBudget());
    const recipients = s.recipientNames.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    const temp = avoid?.length ? 0.7 : 0;
    setGenerating(true, key);
    let out = "";
    try {
      // like the original app (fitRun): when the prompt does not fit the context window — the 🏷️ labels prompt also
      // lists every label, so it is the longest — try again with 60 %, then 35 % of the document text
      for (let i = 0; ; i++) {
        const t = i === 0 ? text : text.slice(0, Math.floor(text.length * (i === 1 ? 0.6 : 0.35)));
        const messages = messagesFor(field, { prompt: promptFor(field), pages: metaPages, text: t, labels: s.labels, recipients, avoid });
        try {
          // Qwen3 / 3.5 think by default; with a tiny max_tokens budget the answer is empty after </think>.
          const r = await eng.chat.completions.create({
            messages,
            temperature: temp,
            top_p: temp > 0 ? 0.9 : 1,
            max_tokens: maxTokensFor(field),
            ...( /qwen3/i.test(key) ? { extra_body: { enable_thinking: false } } : {}),
          });
          out = r.choices[0]?.message?.content || "";
          if (s.debug) console.debug("[meta]", field, key, JSON.stringify(out).slice(0, 240));
          break;
        } catch (e) {
          if (i >= 2 || !/context window|ContextWindowSizeExceeded|prompt tokens/i.test(String((e as Error)?.message || e))) throw e;
          try { await within(eng.resetChat(), 3000); } catch { /* ignore */ }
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

/** For the 🧠 Models card: is this metadata model already on the device? */
export async function llmCached(key: string): Promise<boolean> {
  const m = LLM_BY_KEY[key];
  if (!m) return false;
  try {
    const id = await pickId(m);
    // Bundled q4f16 ships with the app; treat as on-device when that variant is selected.
    if (m.bundled && id === m.id) return true;
    return await hasModelInCache(id, appConfigFor(m, id));
  } catch {
    return false;
  }
}

/** Download a metadata model ahead of time — files only, straight into the cache; nothing is loaded onto the GPU. */
export async function prefetchLlm(key: string): Promise<void> {
  const m = LLM_BY_KEY[key];
  if (!m) return;
  if (isPhone() && m.desktopOnly) return;
  const id = await pickId(m);
  const cfg = appConfigFor(m, id);
  if (await hasModelInCache(id, cfg).catch(() => false)) return;
  await fillCache(id, cfg, m.name);
}

export const unloadLlm = unload;
