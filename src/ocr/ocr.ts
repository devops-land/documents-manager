/* 📝 OCR dispatcher: PP-OCRv6 tiny (default) / medium in one worker, PaddleOCR-VL (desktop, WebGPU) in another.
   If medium or PaddleOCR-VL fails, the real error is reported and the rest of the document is read with tiny.
   If tiny fails, the page gets no text. No automatic rotation anywhere. */
import yaml from "js-yaml";
import { OCR_BY_KEY, DEFAULT_OCR, type OcrEngine, type OcrKey } from "../lib/catalog";
import { cachedBytes, ensureFiles, isCached, type ModelFile } from "../lib/modelcache";
import { hub } from "../lib/hub";
import { getSettings } from "../lib/settings";
import { probeGpu, isPhone } from "../lib/device";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; onProgress?: (p: any) => void };

class WorkerClient {
  private w: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  constructor(private make: () => Worker) {}
  get alive() { return !!this.w; }
  call<T>(msg: Record<string, unknown>, transfer: Transferable[] = [], onProgress?: (p: any) => void): Promise<T> {
    if (!this.w) {
      this.w = this.make();
      this.w.onmessage = (ev) => {
        const m = ev.data || {};
        const p = this.pending.get(m.id);
        if (!p) return;
        if (m.progress) { p.onProgress?.(m.progress); return; }
        this.pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(m.error.message), { name: m.error.name }));
        else p.resolve(m.result ?? m.info);
      };
      this.w.onerror = (e) => {
        const err = new Error("OCR worker crashed: " + (e.message || "unknown error"));
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
        this.kill();
      };
    }
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      this.w!.postMessage({ id, ...msg }, transfer);
    });
  }
  kill() {
    try { this.w?.terminate(); } catch { /* ignore */ }
    this.w = null;
  }
}

const hf = () => getSettings().sources.huggingFace.replace(/\/+$/, "");
const fileUrl = (repo: string, rev: string, path: string) => `${hf()}/${repo}/resolve/${rev}/${path}`;

function onnxFiles(e: OcrEngine): ModelFile[] {
  return [
    { url: fileUrl(e.det!.repo, e.det!.rev, "inference.onnx"), bytes: e.bytes * 0.3 },
    { url: fileUrl(e.rec!.repo, e.rec!.rev, "inference.onnx"), bytes: e.bytes * 0.7 },
    { url: fileUrl(e.rec!.repo, e.rec!.rev, "inference.yml"), bytes: 200_000 },
  ];
}

const readModelFile = (f: ModelFile) => cachedBytes(f.url);

/** The recogniser's character list (PostProcess.character_dict in inference.yml). */
function parseDict(ymlBytes: ArrayBuffer): string[] {
  const doc = yaml.load(new TextDecoder().decode(ymlBytes)) as { PostProcess?: { character_dict?: unknown[] } };
  const d = doc?.PostProcess?.character_dict;
  if (!Array.isArray(d)) throw new Error("inference.yml has no character_dict");
  return d.map((c) => String(c));
}

/* ---------- PP-OCRv6 */
const pp = new WorkerClient(() => new Worker(new URL("./ppocr.worker.js", import.meta.url), { type: "module" }));
let ppKey: OcrKey | null = null;

async function loadPp(key: OcrKey) {
  if (ppKey === key && pp.alive) return;
  const e = OCR_BY_KEY[key];
  const files = onnxFiles(e);
  await ensureFiles("ocr-" + key, e.name, files);
  await hub.makeRoom("ocr");
  if (pp.alive) { pp.kill(); ppKey = null; }
  hub.setLoaded("ocr", key, e.name, "loading");
  try {
    // Asyncify WASM (~26 MiB) cannot ship in the Pages bundle; cache it from jsDelivr so the SW can serve it offline.
    const ortWasmBase = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.3/dist/";
    await ensureFiles("ort-wasm", "ONNX Runtime", [
      { url: ortWasmBase + "ort-wasm-simd-threaded.asyncify.wasm", bytes: 27_190_919 },
      { url: ortWasmBase + "ort-wasm-simd-threaded.asyncify.mjs", bytes: 48_533 },
    ]);
    const [det, rec, yml] = [await readModelFile(files[0]), await readModelFile(files[1]), await readModelFile(files[2])];
    const dict = parseDict(yml);
    const gpu = !isPhone() && (await probeGpu()).webgpu;
    await pp.call({ type: "init", cfg: { name: e.name, det: e.db, dict, dictSize: e.rec!.dictSize, detBytes: det, recBytes: rec, gpu, wasmPaths: ortWasmBase } }, [det, rec]);
    ppKey = key;
    hub.setLoaded("ocr", key, e.name, "ready");
  } catch (err) {
    pp.kill(); ppKey = null; hub.setUnloaded("ocr");
    throw err;
  }
}

/* ---------- PaddleOCR-VL */
const vl = new WorkerClient(() => new Worker("/vendor/paddleocr-vl/vl-worker.mjs", { type: "module" }));
let vlBase: string | null = null;

async function vlFiles(e: OcrEngine): Promise<ModelFile[]> {
  // Tree listing always uses Hugging Face's API (mirrors like R2 do not expose /api/models).
  const r = await fetch(`https://huggingface.co/api/models/${e.vl!.repo}/tree/${e.vl!.rev}?recursive=true`);
  if (!r.ok) throw new Error("PaddleOCR-VL file list: HTTP " + r.status);
  const list = (await r.json()) as { type: string; path: string; size?: number }[];
  return list
    .filter((f) => f.type === "file" && !/^(\.gitattributes|README\.md)$/.test(f.path))
    .map((f) => ({ url: fileUrl(e.vl!.repo, e.vl!.rev, f.path), bytes: f.size }));
}

async function loadVl() {
  const e = OCR_BY_KEY["paddleocr-vl"];
  if (isPhone()) throw new Error("PaddleOCR-VL is desktop-only");
  const g = await probeGpu();
  if (!g.webgpu || !g.f16) throw new Error("PaddleOCR-VL needs WebGPU with shader-f16 (" + (g.why || "no shader-f16") + ")");
  if (!vlBase) {
    // Files go into the model cache first; the service worker then serves the engine's own fetches from it.
    await ensureFiles("ocr-vl", e.name, await vlFiles(e));
    vlBase = `${hf()}/${e.vl!.repo}/resolve/${e.vl!.rev}`;
  }
  if (vl.alive && hub.get().loaded.some((x) => x.kind === "ocr" && x.key === "paddleocr-vl")) return;
  await hub.makeRoom("ocr");
  if (pp.alive) { pp.kill(); ppKey = null; }
  hub.setLoaded("ocr", "paddleocr-vl", e.name, "loading");
  try {
    await vl.call({ type: "init", base: vlBase });
    hub.setLoaded("ocr", "paddleocr-vl", e.name, "ready");
  } catch (err) {
    vl.kill(); hub.setUnloaded("ocr");
    throw err;
  }
}

/* ---------- public API */
let idleT: ReturnType<typeof setTimeout> | undefined;
async function unloadAll() {
  clearTimeout(idleT);
  if (pp.alive) { try { await pp.call({ type: "dispose" }); } catch { /* ignore */ } pp.kill(); }
  if (vl.alive) { try { await vl.call({ type: "dispose" }); } catch { /* ignore */ } vl.kill(); }
  ppKey = null;
  hub.setUnloaded("ocr");
}
hub.register("ocr", unloadAll);

export interface OcrPageResult {
  text: string;
  engine: OcrKey;
  error?: string;
}

/** Read one page image. Falls back to PP-OCRv6 tiny when the chosen engine fails. */
export async function ocrPage(bitmap: ImageBitmap, engine: OcrKey, onStage?: (s: string) => void): Promise<OcrPageResult> {
  clearTimeout(idleT);
  const run = async (key: OcrKey, bmp: ImageBitmap): Promise<string> => {
    if (key === "paddleocr-vl") {
      await loadVl();
      const r = await vl.call<{ text: string }>({ type: "recognize", bitmap: bmp, maxTokens: OCR_BY_KEY[key].vl!.maxTokens, task: "ocr" }, [bmp],
        (p) => p?.kind === "inference" && onStage?.(String(p.stage || "")));
      return r.text;
    }
    await loadPp(key);
    const r = await pp.call<{ text: string }>({ type: "recognize", bitmap: bmp }, [bmp]);
    return r.text;
  };
  let result: OcrPageResult;
  // keep a copy in case the first engine fails and the fallback needs the page again
  const spare = engine !== DEFAULT_OCR ? await createImageBitmap(bitmap) : null;
  try {
    result = { text: await run(engine, bitmap), engine };
    spare?.close();
  } catch (e) {
    const msg = (e as Error).message || String(e);
    if (engine === DEFAULT_OCR || !spare) {
      result = { text: "", engine, error: msg };
    } else {
      try {
        result = { text: await run(DEFAULT_OCR, spare), engine: DEFAULT_OCR, error: OCR_BY_KEY[engine].name + " failed: " + msg };
      } catch (e2) {
        result = { text: "", engine: DEFAULT_OCR, error: msg + " / tiny: " + ((e2 as Error).message || e2) };
      }
    }
  }
  idleT = setTimeout(() => void unloadAll(), hub.idleMs());
  return result;
}

export const unloadOcr = unloadAll;

/** For the 🧠 Models card: are this engine's files on the device? */
export async function ocrCached(key: OcrKey): Promise<boolean> {
  const e = OCR_BY_KEY[key];
  const urls = e.kind === "onnx" ? onnxFiles(e).map((f) => f.url) : [fileUrl(e.vl!.repo, e.vl!.rev, "m6e9-tokenizer.json")];
  for (const u of urls) if (!(await isCached(u))) return false;
  return true;
}

export async function prefetchOcr(key: OcrKey) {
  const e = OCR_BY_KEY[key];
  if (e.kind === "onnx") await ensureFiles("ocr-" + key, e.name, onnxFiles(e));
  else if (!isPhone()) await ensureFiles("ocr-vl", e.name, await vlFiles(e));
  // tiny is always the fallback
  if (key !== DEFAULT_OCR) await ensureFiles("ocr-" + DEFAULT_OCR, OCR_BY_KEY[DEFAULT_OCR].name, onnxFiles(OCR_BY_KEY[DEFAULT_OCR]));
}
