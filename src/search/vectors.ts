/* 🧠 index/search-embeddings.bin — shared meaning-search index, DMV1 format:
     "DMV1" | u32 header length | header JSON {model, dim, quant: "int8", ids: […], updatedAt} (space-padded to 4)
     | Float32 scale per row | Int8 × dim per row   (v ≈ q × scale; rows are L2-normalised before quantising)
   Read from the bucket (only when its ETag changed) and kept on the device; 🔁 Rebuild search index (⚙️ → 🔍 Search)
   embeds every document here and writes a new file. Documents embedded on this device since then are added to the
   file when it is saved (ETag-guarded). Legacy path index/vectors.bin is still read if the new key is missing. */
import { useSyncExternalStore } from "react";
import { s3 } from "../lib/files";
import { getSettings } from "../lib/settings";
import type { DocMeta } from "../lib/types";
import { docText, embedTexts, ensure, fromB64, holdSearch } from "./search";
import { hub } from "../lib/hub";

const KEY = "index/search-embeddings.bin";
/** Older OSS / original-app path; read-only fallback until the next write. */
const LEGACY_KEY = "index/vectors.bin";
/** Model ids and match rules, as in the original app. */
export const VEC_MODELS: Record<string, { id: string; dim: number; floor: number; span: number; zmin: number }> = {
  "granite-311m": { id: "granite-embedding-311m-multilingual-r2-q8", dim: 768, floor: 0.4, span: 0.08, zmin: 1.2 },
};
const SEM_TOP = 20;

interface Vec { hdr: { model: string; dim: number; quant: string; ids: string[]; updatedAt?: string }; scales: Float32Array; data: Int8Array }

export function vecParse(buf: ArrayBuffer): Vec | null {
  const u8 = new Uint8Array(buf);
  if (u8.length < 8 || String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== "DMV1") return null;
  const hl = new DataView(u8.buffer, u8.byteOffset).getUint32(4, true);
  const hdr = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + hl)));
  const n = hdr.ids.length, off = 8 + hl;
  return { hdr, scales: new Float32Array(u8.slice(off, off + 4 * n).buffer), data: new Int8Array(u8.slice(off + 4 * n, off + 4 * n + n * hdr.dim).buffer) };
}
export function vecBuild(hdr: Vec["hdr"], scales: Float32Array, data: Int8Array): Uint8Array {
  const hb = new TextEncoder().encode(JSON.stringify(hdr));
  const hlen = hb.length, pad = (4 - ((8 + hlen) % 4)) % 4;
  const out = new Uint8Array(8 + hlen + pad + scales.byteLength + data.byteLength);
  out.set([68, 77, 86, 49]); new DataView(out.buffer).setUint32(4, hlen + pad, true);
  out.set(hb, 8); out.fill(32, 8 + hlen, 8 + hlen + pad);
  out.set(new Uint8Array(scales.buffer, scales.byteOffset, scales.byteLength), 8 + hlen + pad);
  out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 8 + hlen + pad + scales.byteLength);
  return out;
}
export function quantize(vec: Float32Array) {
  let ss = 0; for (const x of vec) ss += x * x; const nrm = Math.sqrt(ss) || 1;
  let mx = 0; for (const x of vec) mx = Math.max(mx, Math.abs(x / nrm));
  const scale = mx / 127 || 1, q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(vec[i] / nrm / scale)));
  return { q, scale };
}

/* ---------- state for the UI ("🔁 Rebuilding… 40 of 137") */
export interface IndexStatus { count: number; model: string; updatedAt: string; busy: string; error: string }
let status: IndexStatus = { count: 0, model: "", updatedAt: "", busy: "", error: "" };
const ls = new Set<() => void>();
const setStatus = (p: Partial<IndexStatus>) => { status = { ...status, ...p }; ls.forEach((f) => f()); };
export const useIndexStatus = () => useSyncExternalStore((f) => { ls.add(f); return () => ls.delete(f); }, () => status);

let vec: Vec | null = null;
let vecEtag = "";
/* the index lives in memory only (read from the bucket on unlock / 🔄 Refresh) */
async function local(): Promise<Vec | null> { return vec; }
async function store(buf: Uint8Array, etag: string) {
  vec = vecParse(buf.slice().buffer); vecEtag = etag;
  setStatus({ count: vec?.hdr.ids.length || 0, model: vec?.hdr.model || "", updatedAt: vec?.hdr.updatedAt || "" });
}

/** Resolve the index object: prefer search-embeddings.bin, else legacy vectors.bin. */
async function locateIndex(c: NonNullable<ReturnType<typeof s3>>) {
  const objects = await c.list(c.prefix + "index/");
  const prefer = objects.find((o) => o.key === c.prefix + KEY);
  if (prefer) return { listed: prefer, key: KEY };
  const legacy = objects.find((o) => o.key === c.prefix + LEGACY_KEY);
  if (legacy) return { listed: legacy, key: LEGACY_KEY };
  return null;
}

/** Read index/search-embeddings.bin from the bucket (skipped when unchanged). */
export async function loadVectors(): Promise<void> {
  const c = s3(); if (!c) return;
  const hit = await locateIndex(c);
  if (!hit) { vec = null; vecEtag = ""; setStatus({ count: 0, model: "", updatedAt: "" }); return; }
  if (hit.listed.etag && hit.listed.etag === vecEtag && vec) return;
  const b = new Uint8Array(await (await c.get(hit.listed.key)).arrayBuffer());
  if (vecParse(b.buffer)) await store(b, hit.listed.etag);
}

/** Add rows for documents just embedded here that the search index does not have yet. Always writes the new key. */
export async function addVectors(docs: DocMeta[]): Promise<void> {
  const c = s3(); if (!c) return;
  // rows to add: documents with a vector from this device for the selected model that the file does not have yet
  const sel = VEC_MODELS[getSettings().searchModel];
  if (!sel || status.busy) return;
  const v = vec && vec.hdr.model === sel.id && vec.hdr.dim === sel.dim ? vec : null;
  const known = new Set(v?.hdr.ids || []);
  const add = docs.filter((d) => !d.deleted && d.legacy && d.embedding?.model === getSettings().searchModel && d.embedding.dim === sel.dim && !known.has(d.id));
  if (!add.length) return;
  for (let i = 0; i < 5; i++) {
    const hit = await locateIndex(c);
    const dest = (await c.list(c.prefix + KEY)).find((o) => o.key === c.prefix + KEY);
    let base = null as Vec | null;
    if (hit) base = vecParse(await (await c.get(hit.listed.key)).arrayBuffer());
    if (!base || base.hdr.model !== sel.id || base.hdr.dim !== sel.dim) base = { hdr: { model: sel.id, dim: sel.dim, quant: "int8", ids: [] }, scales: new Float32Array(0), data: new Int8Array(0) };
    const ids = base.hdr.ids.slice(), scales = Array.from(base.scales), D = sel.dim;
    const rows: Int8Array[] = ids.map((_, k) => base!.data.subarray(k * D, (k + 1) * D));
    for (const d of add) {
      if (ids.includes(d.id)) continue;
      const { q, scale } = quantize(fromB64(d.embedding!.b64));
      ids.push(d.id); scales.push(scale); rows.push(q);
    }
    const data = new Int8Array(ids.length * D); rows.forEach((r, k) => data.set(r, k * D));
    const out = vecBuild({ ...base.hdr, ids, updatedAt: new Date().toISOString() }, new Float32Array(scales), data);
    // New key: etag-guard only against search-embeddings.bin (legacy file is left in place until rebuild).
    if (await c.putIf(c.prefix + KEY, new Blob([out as BlobPart]), "application/octet-stream", dest?.etag || "")) {
      const l = (await c.list(c.prefix + KEY)).find((o) => o.key === c.prefix + KEY);
      await store(out, l?.etag || "");
      return;
    }
  }
}

/** 🔁 Rebuild search index: embed every document with the selected model and write a new index/search-embeddings.bin. */
export async function rebuildIndex(docs: DocMeta[], load: (d: DocMeta) => Promise<DocMeta | undefined> = async (d) => d): Promise<number> {
  const sel = VEC_MODELS[getSettings().searchModel];
  if (!sel) throw new Error("This search model has no index format.");
  const c = s3();
  if (!c) throw new Error("🔒 Unlock and set up ☁️ Storage first: the index is saved in the bucket.");
  const list = docs.filter((d) => !d.deleted);
  const release = holdSearch();
  // while the model downloads / loads, say so (the first time this is ~85–200 MB)
  const paint = () => { const a = hub.get(); setStatus({ busy: a.downloading ? `⬇️ Downloading search model…${a.pct != null ? " " + a.pct + "%" : ""}` : "🧠 Loading search model…" }); };
  paint();
  const t = setInterval(paint, 500);
  try {
    try { await ensure(); } finally { clearInterval(t); }
    setStatus({ busy: `🔁 Rebuilding… 0 of ${list.length}`, error: "" });
    const ids: string[] = [], scales = new Float32Array(list.length), data = new Int8Array(list.length * sel.dim);
    // the full text is in meta/<id>.json: read a few documents ahead while embedding
    const ahead: Promise<DocMeta | undefined>[] = [];
    const get = (i: number) => (ahead[i] ||= load(list[i]).catch(() => list[i]));
    for (let i = 0; i < list.length; i++) {
      for (let k = 1; k <= 4 && i + k < list.length; k++) void get(i + k);
      const d = (await get(i)) || list[i];
      delete ahead[i];
      const { rows } = await embedTexts([docText(d)], "passage"); // one at a time: the counter moves right away
      const r = rows[0];
      if (r.length !== sel.dim) throw new Error(`model gave ${r.length} values, ${sel.dim} expected`);
      const { q, scale } = quantize(r);
      const n = ids.length; ids.push(d.id); scales[n] = scale; data.set(q, n * sel.dim);
      setStatus({ busy: `🔁 Rebuilding… ${i + 1} of ${list.length}` });
      await new Promise((res) => setTimeout(res, 0));
    }
    const out = vecBuild({ model: sel.id, dim: sel.dim, quant: "int8", ids, updatedAt: new Date().toISOString() }, scales.slice(0, ids.length), data.slice(0, ids.length * sel.dim));
    const etag = await c.put(c.prefix + KEY, new Blob([out as BlobPart]), "application/octet-stream");
    await store(out, etag);
    return ids.length;
  } catch (e) {
    setStatus({ error: "❌ " + (e as Error).message });
    throw e;
  } finally {
    release();
    setStatus({ busy: "" });
  }
}

/** "ready" = can search; "rebuild" = no index for the selected model; "busy" = rebuilding. */
export async function indexState(): Promise<"ready" | "rebuild" | "busy"> {
  if (status.busy) return "busy";
  const v = await local(); const sel = VEC_MODELS[getSettings().searchModel];
  return v && sel && v.hdr.model === sel.id && v.hdr.dim === sel.dim && v.hdr.ids.length ? "ready" : "rebuild";
}

/** query → [{id, cos}] best first, with the original app's rules: above the model's floor, close to the best match,
    and clearly above this query's average (z-score). Includes documents embedded here that are not in the file yet. */
export async function semantic(q: string, docs: DocMeta[]): Promise<{ id: string; cos: number }[]> {
  const sel = VEC_MODELS[getSettings().searchModel];
  if (!sel) return [];
  const v = await local();
  const ok = v && v.hdr.model === sel.id && v.hdr.dim === sel.dim ? v : null;
  const known = new Set(ok?.hdr.ids || []);
  const extra = docs.filter((d) => !known.has(d.id) && d.embedding?.model === getSettings().searchModel && d.embedding.dim === sel.dim);
  if (!ok && !extra.length) return [];
  const { rows } = await embedTexts([q], "query");
  const qv = rows[0];
  let qn = 0; for (const x of qv) qn += x * x; qn = Math.sqrt(qn) || 1;
  const ids: string[] = [], c: number[] = [];
  if (ok) {
    const D = sel.dim;
    for (let k = 0; k < ok.hdr.ids.length; k++) {
      let s = 0; const off = k * D;
      for (let i = 0; i < D; i++) s += qv[i] * ok.data[off + i];
      ids.push(ok.hdr.ids[k]); c.push((s * ok.scales[k]) / qn);
    }
  }
  for (const d of extra) {
    const v2 = fromB64(d.embedding!.b64); let s = 0, n2 = 0;
    for (let i = 0; i < v2.length; i++) { s += qv[i] * v2[i]; n2 += v2[i] * v2[i]; }
    ids.push(d.id); c.push(s / qn / (Math.sqrt(n2) || 1));
  }
  const n = c.length; if (!n) return [];
  let mean = 0; for (const x of c) mean += x; mean /= n;
  let sd = 0; for (const x of c) sd += (x - mean) * (x - mean); sd = Math.sqrt(sd / n) || 1;
  const idx = [...c.keys()].sort((a, b) => c[b] - c[a]).slice(0, SEM_TOP), best = c[idx[0]];
  return idx.filter((i) => c[i] >= sel.floor && c[i] >= best - sel.span && (c[i] - mean) / sd >= sel.zmin).map((i) => ({ id: ids[i], cos: +c[i].toFixed(4) }));
}
