/* 🔍 Search embeddings with transformers.js in a worker (WASM, so it never competes with WebLLM for the GPU).
   Messages: {id,type:"init",hf,dtype,remoteHost} → {id,result:{ok}}; {id,type:"embed",texts} → {id,result:Float32Array[]};
   {id,type:"dispose"}. */
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

let ex: FeatureExtractionPipeline | null = null;
let cur = "";

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data || {};
  const id = m.id;
  try {
    if (m.type === "init") {
      if (!ex || cur !== m.hf + "|" + (m.remoteHost || "")) {
        env.allowLocalModels = false;
        env.useBrowserCache = true;
        if (m.remoteHost) env.remoteHost = String(m.remoteHost).replace(/\/+$/, "") + "/";
        if (ex) { await ex.dispose(); ex = null; }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const make = pipeline as unknown as (task: string, model: string, opts: Record<string, unknown>) => Promise<any>;
        ex = (await make("feature-extraction", m.hf, {
          dtype: m.dtype,
          device: "wasm",
          progress_callback: (p: { status?: string; loaded?: number; total?: number; file?: string }) => {
            if (p.status === "progress") self.postMessage({ id, progress: { kind: "download", file: p.file, loaded: p.loaded, total: p.total } });
          },
        })) as FeatureExtractionPipeline;
        cur = m.hf + "|" + (m.remoteHost || "");
      }
      self.postMessage({ id, result: { ok: true } });
    } else if (m.type === "embed") {
      if (!ex) throw new Error("search model not loaded");
      const out = await ex(m.texts as string[], { pooling: "mean", normalize: true });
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
