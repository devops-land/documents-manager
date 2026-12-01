// Documents Manager: runs PaddleOCR-VL (WebGPU) in a dedicated module worker so loading the ~1.9 GB of weights
// never blocks the page. The model base URL comes with the init message (local model folder or Hugging Face). Protocol (postMessage):
//   → { id, type: "init", base }                                ← { id, ok: true, info } | { id, error }
//   → { id, type: "recognize", bitmap, maxTokens, task }    ← { id, progress } … then { id, ok: true, result: { text, tokens, ms, tokensPerSecond } } | { id, error }
//   → { id, type: "dispose" }                               ← { id, ok: true }
let createPaddleOcrVlEngine = null;

let engine = null;
let pending = null;

function errOf(e) {
  return { name: (e && e.name) || "Error", message: String((e && (e.message || e)) || "unknown error").slice(0, 600), stack: String((e && e.stack) || "").slice(0, 1500) };
}

async function init(base) {
  if (engine) return { warm: true };
  if (pending) return pending;
  pending = (async () => {
    if (!self.navigator || !self.navigator.gpu) throw new Error("WebGPU is not available in this browser's workers (needs iOS 26 / Safari 26, or Chrome)");
    let adapter = null;
    try { adapter = await self.navigator.gpu.requestAdapter({ powerPreference: "high-performance" }); }
    catch (e) { throw new Error("WebGPU adapter request failed: " + ((e && e.message) || e)); }
    if (!adapter) throw new Error("WebGPU has no GPU adapter on this device");
    if (!(adapter.features && adapter.features.has("shader-f16"))) throw new Error("this GPU has no WebGPU shader-f16 support (PaddleOCR-VL needs it)");
    const lim = adapter.limits || {};
    if (base) globalThis.__PVL_MODEL_BASE__ = base;
    if (!createPaddleOcrVlEngine) ({ createPaddleOcrVlEngine } = await import("./browser_ocr_runtime.mjs"));
    engine = await createPaddleOcrVlEngine();
    return { warm: false, maxBufferSize: lim.maxBufferSize, maxStorageBufferBindingSize: lim.maxStorageBufferBindingSize };
  })();
  try { return await pending; } finally { pending = null; }
}

self.onmessage = async (ev) => {
  const m = ev.data || {};
  const id = m.id;
  try {
    if (m.type === "init") {
      self.postMessage({ id, ok: true, info: await init(m.base) });
    } else if (m.type === "recognize") {
      await init(m.base);
      const bmp = m.bitmap;
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      c.getContext("2d", { willReadFrequently: true }).drawImage(bmp, 0, 0);
      try { bmp.close(); } catch (e) {}
      const t0 = performance.now();
      let lastAsset = "";
      const r = await engine.recognizeCanvas(c, {
        task: m.task || "ocr",
        maxGeneratedTokens: m.maxTokens || 512,
        onProgress: (u) => {
          if (!u) return;
          if (u.kind === "download") {
            // throttle: one message per asset change or per ~2 % of the model
            const pct = u.modelTotalBytes ? Math.floor((u.modelLoadedBytes || 0) / u.modelTotalBytes * 50) : 0;
            const key = u.asset + "|" + pct;
            if (key === lastAsset) return;
            lastAsset = key;
            self.postMessage({ id, progress: { kind: "download", asset: u.asset, modelLoadedBytes: u.modelLoadedBytes, modelTotalBytes: u.modelTotalBytes } });
          } else if (u.kind === "inference") {
            self.postMessage({ id, progress: { kind: "inference", stage: u.stage, detail: u.detail } });
          }
        },
      });
      c.width = c.height = 1;
      self.postMessage({ id, ok: true, result: {
        text: String((r && r.text) || ""),
        tokens: (r && r.greedy && r.greedy.tokenIds && r.greedy.tokenIds.length) || 0,
        ms: Math.round(performance.now() - t0),
        tokensPerSecond: (r && r.tokensPerSecond) || 0,
      } });
    } else if (m.type === "dispose") {
      const e = engine; engine = null;
      if (e) { try { await e.dispose(); } catch (err) {} }
      self.postMessage({ id, ok: true });
    } else {
      throw new Error("unknown request " + m.type);
    }
  } catch (e) {
    self.postMessage({ id, error: errOf(e) });
  }
};
