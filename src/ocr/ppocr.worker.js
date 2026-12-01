/* PP-OCRv6 (tiny or medium) in a module Web Worker, so the page never blocks.
   det (DB) + rec (CTC) ONNX models from PaddlePaddle (Apache-2.0) on onnxruntime-web (WASM, plus WebGPU for detection
   on desktops when available). The WebGPU/asyncify WASM (~26 MiB) is loaded from the jsDelivr CDN (same ORT
   version as package.json) so Cloudflare Pages never has to host a file over its 25 MiB asset limit.
   No automatic rotation: pages are read as they are (crop/straighten happens before).
   Pre/post-processing follows PaddleOCR: DetResizeForTest + NormalizeImage (BGR, ImageNet mean/std), DBPostProcess
   (values from each model's inference.yml), get_rotate_crop_image (rot90 when h/w ≥ 1.5), RecResizeImg 3×48×W
   ((x/255−0.5)/0.5, zero pad), CTCLabelDecode (blank 0, dictionary from inference.yml, last class = space).
   The main thread downloads/caches the model files and hands the bytes over (transferred, not copied).
   Messages: {id,type:"init",cfg:{name,det,dict,detBytes,recBytes,gpu,wasmPaths}} → {id,info};
             {id,type:"recognize",bitmap} → {id,result:{text,boxes,lines,ms,detMs,recMs}};
             progress → {id,progress:{kind,…}}; {id,type:"dispose"}; errors → {id,error:{name,message,stack}}. */
import * as ort from "onnxruntime-web/webgpu";

const ORT_WASM_CDN = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.24.3/dist/";

let DET = { thresh: 0.2, boxThresh: 0.45, unclip: 1.4, minSize: 3, maxCandidates: 3000 };
const REC_H = 48, REC_MIN_W = 320, REC_MAX_W = 3200, REC_BATCH_PIXELS = 6 * 640, REC_MIN_SCORE = 0.3;
let S = null;   // { det, rec, dict, cfg, detEp }

function post(m, transfer) { self.postMessage(m, transfer || []); }
function errOf(e) { return { name: (e && e.name) || "Error", message: String((e && (e.message || e)) || "unknown error").slice(0, 600), stack: String((e && e.stack) || "").slice(0, 2000) }; }

async function init(id, cfg) {
  if (S) return S.info;
  const t0 = performance.now();
  if (cfg.det && typeof cfg.det === "object") {   // per-model DBPostProcess values (inference.yml)
    const d = cfg.det, num = (v, lo, hi, def) => (typeof v === "number" && v >= lo && v <= hi ? v : def);
    DET = { thresh: num(d.thresh, 0.01, 0.99, 0.2), boxThresh: num(d.boxThresh, 0.01, 0.99, 0.45), unclip: num(d.unclip, 0.5, 4, 1.4), minSize: 3, maxCandidates: num(d.maxCandidates, 1, 10000, 3000) };
  }
  // CDN (or a pre-cached same URL via dm-models) — never Vite-bundled; asyncify is ~26 MiB.
  ort.env.wasm.wasmPaths = typeof cfg.wasmPaths === "string" && cfg.wasmPaths ? cfg.wasmPaths : ORT_WASM_CDN;
  const hc = (self.navigator && navigator.hardwareConcurrency) || 2;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, hc - 1)) : 1;
  ort.env.wasm.proxy = false;
  const dict = cfg.dict;
  if (!Array.isArray(dict) || dict.length < 100) throw new Error("dictionary looks wrong (" + (dict && dict.length) + " entries)");
  if (cfg.dictSize && dict.length !== cfg.dictSize) throw new Error("dictionary has " + dict.length + " entries, expected " + cfg.dictSize);
  const detBytes = new Uint8Array(cfg.detBytes), recBytes = new Uint8Array(cfg.recBytes);
  post({ id, progress: { kind: "init", stage: "starting the models" } });
  const opts = { graphOptimizationLevel: "all" };
  let det = null, detEp = "wasm";
  if (cfg.gpu && self.navigator && navigator.gpu) {
    try { det = await ort.InferenceSession.create(detBytes, Object.assign({ executionProviders: ["webgpu"] }, opts)); detEp = "webgpu"; }
    catch (e) { det = null; post({ id, progress: { kind: "init", stage: "WebGPU not usable for detection (" + errOf(e).message.slice(0, 160) + "), using WASM" } }); }
  }
  if (!det) det = await ort.InferenceSession.create(detBytes, Object.assign({ executionProviders: ["wasm"] }, opts));
  const rec = await ort.InferenceSession.create(recBytes, Object.assign({ executionProviders: ["wasm"] }, opts));
  cfg.detBytes = cfg.recBytes = null;   // the sessions own the weights now; do not keep a second copy
  const info = { model: cfg.name || "", det: DET, detEp, recEp: "wasm", threads: ort.env.wasm.numThreads, dict: dict.length, loadMs: Math.round(performance.now() - t0), ort: ort.env.versions && ort.env.versions.web };
  S = { det, rec, dict, cfg, info };
  return info;
}

/* ---------- detection */
function detInput(bitmap, maxSide) {
  const W = bitmap.width, H = bitmap.height;
  let k = Math.min(1, maxSide / Math.max(W, H));
  let dw = Math.max(32, Math.round(W * k / 32) * 32), dh = Math.max(32, Math.round(H * k / 32) * 32);
  const c = new OffscreenCanvas(dw, dh), g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high"; g.drawImage(bitmap, 0, 0, dw, dh);
  const px = g.getImageData(0, 0, dw, dh).data, n = dw * dh, x = new Float32Array(3 * n);
  // channel order B, G, R (PaddleOCR reads BGR); mean/std indexed by channel position
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    x[i] = (px[p + 2] / 255 - 0.485) / 0.229;
    x[n + i] = (px[p + 1] / 255 - 0.456) / 0.224;
    x[2 * n + i] = (px[p] / 255 - 0.406) / 0.225;
  }
  c.width = c.height = 0;
  return { x, dw, dh, sx: W / dw, sy: H / dh };
}
function hull(pts) {   // Andrew's monotone chain; pts = [[x,y],…]
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  lo.pop(); up.pop();
  return lo.concat(up);
}
function minAreaRect(h) {   // rotating calipers → { c:[x,y], u:[ux,uy], n:[nx,ny], w, h }
  if (h.length < 3) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of h) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return { c: [(x0 + x1) / 2, (y0 + y1) / 2], u: [1, 0], n: [0, 1], w: x1 - x0, h: y1 - y0 };
  }
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    let ux = b[0] - a[0], uy = b[1] - a[1]; const L = Math.hypot(ux, uy); if (!L) continue;
    ux /= L; uy /= L; const nx = -uy, ny = ux;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const p of h) { const pa = p[0] * ux + p[1] * uy, pb = p[0] * nx + p[1] * ny; if (pa < a0) a0 = pa; if (pa > a1) a1 = pa; if (pb < b0) b0 = pb; if (pb > b1) b1 = pb; }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) {
      const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
      best = { area, c: [ux * ca + nx * cb, uy * ca + ny * cb], u: [ux, uy], n: [nx, ny], w: a1 - a0, h: b1 - b0 };
    }
  }
  return best;
}
function corners(r, dw, dh) {   // ordered like PaddleOCR get_mini_boxes: tl, tr, br, bl
  const ex = (sa, sb) => [r.c[0] + sa * r.u[0] * r.w / 2 + sb * r.n[0] * r.h / 2, r.c[1] + sa * r.u[1] * r.w / 2 + sb * r.n[1] * r.h / 2];
  const p = [ex(-1, -1), ex(1, -1), ex(1, 1), ex(-1, 1)].sort((a, b) => a[0] - b[0]);
  const [l0, l1] = p[0][1] <= p[1][1] ? [p[0], p[1]] : [p[1], p[0]];
  const [r0, r1] = p[2][1] <= p[3][1] ? [p[2], p[3]] : [p[3], p[2]];
  return [l0, r0, r1, l1];
}
function boxScore(prob, dw, dh, q) {   // mean probability inside the quad (PaddleOCR "fast" score)
  let x0 = dw, y0 = dh, x1 = 0, y1 = 0;
  for (const p of q) { x0 = Math.min(x0, Math.floor(p[0])); y0 = Math.min(y0, Math.floor(p[1])); x1 = Math.max(x1, Math.ceil(p[0])); y1 = Math.max(y1, Math.ceil(p[1])); }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(dw - 1, x1); y1 = Math.min(dh - 1, y1);
  const inside = (x, y) => { let s = 0; for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (c !== 0) { const sg = c > 0 ? 1 : -1; if (s && sg !== s) return false; s = sg; } } return true; };
  let sum = 0, n = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(x, y)) { sum += prob[y * dw + x]; n++; }
  return n ? sum / n : 0;
}
function dbPost(prob, dw, dh) {
  const N = dw * dh, lab = new Uint8Array(N), stack = new Int32Array(N);
  const rowMin = new Int32Array(dh).fill(0x7fffffff), rowMax = new Int32Array(dh).fill(-1);
  const boxes = [];
  for (let s = 0; s < N && boxes.length < DET.maxCandidates; s++) {
    if (lab[s] || prob[s] <= DET.thresh) continue;
    let sp = 0, area = 0; const rows = [];
    stack[sp++] = s; lab[s] = 1;
    while (sp) {
      const i = stack[--sp], y = (i / dw) | 0, x = i - y * dw; area++;
      if (rowMax[y] < 0) rows.push(y);
      if (x < rowMin[y]) rowMin[y] = x; if (x > rowMax[y]) rowMax[y] = x;
      for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= dh) continue;
        for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if ((!dx && !dy) || xx < 0 || xx >= dw) continue;
          const j = yy * dw + xx; if (!lab[j] && prob[j] > DET.thresh) { lab[j] = 1; stack[sp++] = j; } } }
    }
    const pts = [];
    for (const y of rows) { pts.push([rowMin[y], y], [rowMax[y], y]); rowMin[y] = 0x7fffffff; rowMax[y] = -1; }
    if (area < 4) continue;
    const r = minAreaRect(hull(pts));
    if (!r || Math.min(r.w, r.h) < DET.minSize) continue;
    const q = corners(r, dw, dh);
    if (boxScore(prob, dw, dh, q) < DET.boxThresh) continue;
    const d = (r.w * r.h) * DET.unclip / (2 * (r.w + r.h));   // pyclipper offset distance for a rectangle
    const u = { c: r.c, u: r.u, n: r.n, w: r.w + 2 * d, h: r.h + 2 * d };
    if (Math.min(u.w, u.h) < DET.minSize + 2) continue;
    boxes.push(corners(u, dw, dh));
  }
  return boxes;
}

/* ---------- crop + recognition */
function crop(bitmap, q) {
  const [tl, tr, br, bl] = q, D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.max(1, Math.round(Math.max(D(tl, tr), D(bl, br)))), h = Math.max(1, Math.round(Math.max(D(tl, bl), D(tr, br))));
  if (w < 3 || h < 3) return null;
  const A = [[(tr[0] - tl[0]) / w, (bl[0] - tl[0]) / h], [(tr[1] - tl[1]) / w, (bl[1] - tl[1]) / h]];
  const det = A[0][0] * A[1][1] - A[0][1] * A[1][0]; if (Math.abs(det) < 1e-9) return null;
  const a = A[1][1] / det, b = -A[1][0] / det, c = -A[0][1] / det, d = A[0][0] / det;
  const cv = new OffscreenCanvas(w, h), g = cv.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h);
  g.setTransform(a, b, c, d, -(a * tl[0] + c * tl[1]), -(b * tl[0] + d * tl[1]));
  g.drawImage(bitmap, 0, 0);
  if (h / w >= 1.5) {   // np.rot90: counter-clockwise
    const r = new OffscreenCanvas(h, w), gr = r.getContext("2d");
    gr.translate(0, w); gr.rotate(-Math.PI / 2); gr.drawImage(cv, 0, 0);
    cv.width = cv.height = 0;
    return r;
  }
  return cv;
}
async function recBatch(items) {
  const maxRatio = Math.max(REC_MIN_W / REC_H, ...items.map((it) => it.ratio));
  const W = Math.min(REC_MAX_W, Math.ceil(REC_H * maxRatio)), n = items.length, plane = REC_H * W;
  const x = new Float32Array(n * 3 * plane);   // zero = padding after normalisation
  const c = new OffscreenCanvas(W, REC_H), g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  items.forEach((it, k) => {
    const rw = Math.max(1, Math.min(W, Math.ceil(REC_H * it.ratio)));
    g.clearRect(0, 0, W, REC_H); g.drawImage(it.cv, 0, 0, rw, REC_H);
    const px = g.getImageData(0, 0, rw, REC_H).data, base = k * 3 * plane;
    for (let y = 0; y < REC_H; y++) for (let xx = 0; xx < rw; xx++) {
      const p = (y * rw + xx) * 4, o = y * W + xx;
      x[base + o] = (px[p + 2] / 255 - 0.5) / 0.5;
      x[base + plane + o] = (px[p + 1] / 255 - 0.5) / 0.5;
      x[base + 2 * plane + o] = (px[p] / 255 - 0.5) / 0.5;
    }
  });
  c.width = c.height = 0;
  const out = await S.rec.run({ x: new ort.Tensor("float32", x, [n, 3, REC_H, W]) });
  const t = out[S.rec.outputNames[0]] || Object.values(out)[0];
  const [, T, C] = t.dims, data = t.data, dict = S.dict, space = dict.length + 1;
  const res = [];
  for (let k = 0; k < n; k++) {
    let s = "", prev = -1, sc = 0, cnt = 0;
    for (let ti = 0; ti < T; ti++) {
      const off = (k * T + ti) * C; let bi = 0, bv = data[off];
      for (let ci = 1; ci < C; ci++) { const v = data[off + ci]; if (v > bv) { bv = v; bi = ci; } }
      if (bi !== 0 && bi !== prev) { s += bi === space ? " " : (dict[bi - 1] || ""); sc += bv; cnt++; }
      prev = bi;
    }
    res.push({ text: s.trim(), score: cnt ? sc / cnt : 0 });
  }
  if (t.dispose) t.dispose();
  return res;
}
function layout(items) {   // reading order: lines top → bottom, words left → right
  const its = items.map((it) => {
    const q = it.q, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    const h = Math.max(1, (Math.hypot(q[0][0] - q[3][0], q[0][1] - q[3][1]) + Math.hypot(q[1][0] - q[2][0], q[1][1] - q[2][1])) / 2);
    return { text: it.text, cy, h, x: Math.min(q[0][0], q[3][0]) };
  }).sort((a, b) => a.cy - b.cy);
  const lines = [];
  for (const it of its) {
    const L = lines.length ? lines[lines.length - 1] : null;
    if (L && Math.abs(it.cy - L.cy) < 0.5 * Math.min(it.h, L.h)) { L.items.push(it); L.cy = (L.cy * (L.items.length - 1) + it.cy) / L.items.length; L.h = Math.max(L.h, it.h); }
    else lines.push({ cy: it.cy, h: it.h, items: [it] });
  }
  const hs = its.map((i) => i.h).sort((a, b) => a - b), mh = hs.length ? hs[hs.length >> 1] : 10;
  let out = "", prevCy = null;
  for (const L of lines) {
    L.items.sort((a, b) => a.x - b.x);
    const txt = L.items.map((i) => i.text).join(" ");
    if (prevCy != null) out += (L.cy - prevCy > 2.2 * mh) ? "\n\n" : "\n";
    out += txt; prevCy = L.cy;
  }
  return { text: out.trim(), lines: lines.length };
}
async function recognize(id, bitmap) {
  if (!S) throw new Error("PP-OCRv6 is not loaded");
  const t0 = performance.now();
  const din = detInput(bitmap, S.cfg.maxSide || 1600);
  const dout = await S.det.run({ x: new ort.Tensor("float32", din.x, [1, 3, din.dh, din.dw]) });
  const pt = dout[S.det.outputNames[0]] || Object.values(dout)[0];
  let prob = pt.data;
  if (S.info.detEp === "webgpu" && pt.getData) prob = await pt.getData();
  const qs = dbPost(prob, din.dw, din.dh).map((q) => q.map((p) => [Math.min(bitmap.width, Math.max(0, p[0] * din.sx)), Math.min(bitmap.height, Math.max(0, p[1] * din.sy))]));
  if (pt.dispose) pt.dispose();
  const detMs = Math.round(performance.now() - t0);
  post({ id, progress: { kind: "inference", stage: "found " + qs.length + " text boxes", p: 0.3 } });
  const crops = [];
  for (const q of qs) { const cv = crop(bitmap, q); if (cv) crops.push({ q, cv, ratio: cv.width / cv.height }); }
  const order = crops.map((_, i) => i).sort((a, b) => crops[a].ratio - crops[b].ratio);
  const found = [];
  for (let i = 0; i < order.length;) {
    const batch = [];
    let W = REC_MIN_W;
    while (i < order.length) {
      const it = crops[order[i]], w2 = Math.min(REC_MAX_W, Math.max(W, Math.ceil(REC_H * it.ratio)));
      if (batch.length && (batch.length + 1) * w2 > REC_BATCH_PIXELS) break;
      batch.push(it); W = w2; i++;
      if (batch.length >= 8) break;
    }
    const r = await recBatch(batch);
    batch.forEach((it, k) => { it.cv.width = it.cv.height = 0; if (r[k].text && r[k].score >= REC_MIN_SCORE) found.push({ q: it.q, text: r[k].text }); });
    post({ id, progress: { kind: "inference", stage: "reading", p: 0.3 + 0.7 * i / order.length } });
  }
  const L = layout(found);
  return { text: L.text, boxes: qs.length, kept: found.length, lines: L.lines, ms: Math.round(performance.now() - t0), detMs, recMs: Math.round(performance.now() - t0) - detMs, detEp: S.info.detEp };
}

self.onmessage = async (ev) => {
  const m = ev.data || {}, id = m.id;
  try {
    if (m.type === "init") post({ id, info: await init(id, m.cfg || {}) });
    else if (m.type === "recognize") {
      const bmp = m.bitmap;
      try { post({ id, result: await recognize(id, bmp) }); } finally { try { bmp.close(); } catch (e) {} }
    } else if (m.type === "dispose") {
      const s = S; S = null;
      if (s) { try { await s.det.release(); } catch (e) {} try { await s.rec.release(); } catch (e) {} }
      post({ id, result: { ok: true } });
    } else post({ id, error: { name: "Error", message: "unknown message " + m.type } });
  } catch (e) { post({ id, error: errOf(e) }); }
};
