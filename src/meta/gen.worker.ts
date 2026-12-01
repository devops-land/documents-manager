/* 🧾 Metadata text-generation with transformers.js (Granite Nano ONNX-web).
   Messages: {id,type:"init",hf,dtype,device,remoteHost} → {id,result:{ok}};
   {id,type:"generate",messages,max_new_tokens,temperature,top_p} → {id,result:string};
   {id,type:"dispose"}. */
import { env, pipeline, type TextGenerationPipeline } from "@huggingface/transformers";

let gen: TextGenerationPipeline | null = null;
let cur = "";

/** Drop Cache Storage entries for this model that are HTML (SPA shell). */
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

/** ONNX file stem for the selected dtype (Granite Nano uses model_q4f16 / model_q4 / …). */
function onnxBase(dtype: string) {
  const d = String(dtype || "q4f16");
  if (d === "q4") return "model_q4";
  if (d === "fp16") return "model_fp16";
  if (d === "fp32") return "model";
  return "model_q4f16";
}

/** Count external-data chunks on the model host (0 = single-file ONNX). */
async function countExternalDataChunks(hf: string, dtype: string, remoteHost: string): Promise<number> {
  const host = remoteHost.replace(/\/+$/, "") + "/";
  const base = onnxBase(dtype);
  const url = (name: string) => `${host}${hf}/resolve/main/onnx/${name}`;
  const ok = async (name: string) => {
    try {
      const r = await fetch(url(name), { method: "HEAD", cache: "no-store" });
      if (r.ok) return true;
      const g = await fetch(url(name), { method: "GET", headers: { Range: "bytes=0-0" }, cache: "no-store" });
      return g.ok || g.status === 206;
    } catch {
      return false;
    }
  };
  if (!(await ok(`${base}.onnx_data`))) return 0;
  let n = 1;
  while (n < 64 && (await ok(`${base}.onnx_data_${n}`))) n++;
  return n;
}

async function loadPipeline(hf: string, dtype: string, device: string, remoteHost: string | undefined, id: unknown) {
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  if (remoteHost) env.remoteHost = String(remoteHost).replace(/\/+$/, "") + "/";
  else env.remoteHost = "https://huggingface.co/";
  if (gen) { await gen.dispose(); gen = null; }
  const chunks = await countExternalDataChunks(hf, dtype, env.remoteHost);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const make = pipeline as unknown as (task: string, model: string, opts: Record<string, unknown>) => Promise<any>;
  return (await make("text-generation", hf, {
    dtype,
    device,
    ...(chunks > 0 ? { use_external_data_format: chunks } : {}),
    progress_callback: (p: { status?: string; loaded?: number; total?: number; file?: string }) => {
      if (p.status === "progress") self.postMessage({ id, progress: { kind: "download", file: p.file, loaded: p.loaded, total: p.total } });
    },
  })) as TextGenerationPipeline;
}

function replyText(out: unknown): string {
  const first = Array.isArray(out) ? out[0] : out;
  const gt = (first as { generated_text?: unknown })?.generated_text;
  if (typeof gt === "string") return gt;
  if (Array.isArray(gt) && gt.length) {
    const last = gt[gt.length - 1] as { content?: unknown };
    if (typeof last?.content === "string") return last.content;
  }
  return String(gt ?? "");
}

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data || {};
  const id = m.id;
  try {
    if (m.type === "init") {
      const key = [m.hf, m.dtype, m.device, m.remoteHost || ""].join("|");
      if (!gen || cur !== key) {
        await purgeHtmlModelCache(String(m.hf));
        try {
          gen = await loadPipeline(String(m.hf), String(m.dtype || "q4f16"), String(m.device || "webgpu"), m.remoteHost, id);
        } catch (e) {
          const msg = String((e as Error)?.message || e);
          if (/<!doctype|Unexpected token\s*['"]</i.test(msg)) {
            await purgeHtmlModelCache(String(m.hf));
            env.useBrowserCache = false;
            try {
              gen = await loadPipeline(String(m.hf), String(m.dtype || "q4f16"), String(m.device || "webgpu"), m.remoteHost, id);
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
    } else if (m.type === "generate") {
      if (!gen) throw new Error("metadata model not loaded");
      const temperature = Number(m.temperature) || 0;
      const out = await gen(m.messages as { role: string; content: string }[], {
        max_new_tokens: Number(m.max_new_tokens) || 48,
        do_sample: temperature > 0,
        temperature: temperature > 0 ? temperature : undefined,
        top_p: temperature > 0 ? Number(m.top_p) || 0.9 : undefined,
      });
      self.postMessage({ id, result: replyText(out) });
    } else if (m.type === "dispose") {
      if (gen) { await gen.dispose(); gen = null; cur = ""; }
      self.postMessage({ id, result: { ok: true } });
    }
  } catch (e) {
    self.postMessage({ id, error: { name: (e as Error)?.name || "Error", message: String((e as Error)?.message || e) } });
  }
};
