/* 📇 The bucket's list index (same files and rules as the original server version), so the list loads from a few
   index files instead of one request per document:

     index/manifest.json   {version, count, list: [{year, key, count}], preview: {year: key}, uploadIds: {uploadId: id},
                            overridesBaked | datesBaked: {id: at}, labels, fts, vocab, …}   (built by the indexer)
     index/list/…json      {rows: [[n, id, date, title, titleDe, sender, labels[], pageCount, needsReview], …]}
     index/preview/…json   {p: {id: one-line preview}}
     index/fresh.json      {v: 1, docs: {id: {n, row, preview, at, uploadId, s: [suggestable words]}}, t: {token: [n…]}, hw}
                           documents filed since the last index build; dropped once manifest.uploadIds maps their uploadId
     index/overrides.json  {v: 1, dates: {id: {row, orig, preview, at, date?, title?, titleDe?, sender?, labels?}}}
                           edits since the last index build (row = the full list row as it is now); ignored once
                           manifest.overridesBaked[id] >= at

   List = manifest rows + fresh rows (not baked) + active override rows. All writes are ETag-guarded (If-Match). */
import type { S3 } from "./s3";

export type Row = [number, string, string, string, string, string, string[], number, number];
export interface IndexDoc { row: Row; preview: string }
interface Fresh { v: number; docs: Record<string, { n: number; row: Row; preview: string; at: string; uploadId?: string; s?: string[] }>; t: Record<string, number[]>; hw?: number }
interface OvEntry { row: Row; orig?: string[]; preview?: string; at: string; [k: string]: unknown }

let manifest: Record<string, any> | null = null;
let base = new Map<string, IndexDoc>();   // committed + fresh rows, before overrides
let committedMax = 0;
export const hasIndex = () => !!manifest;

const json = async (c: S3, key: string) => { const r = await c.getMaybe(c.prefix + key, false); if (!r) return null; try { return { v: JSON.parse(r.text), etag: r.etag }; } catch { return null; } };
const isBaked = (m: any, id: string, d: { uploadId?: string }) => !!(d.uploadId && m?.uploadIds && m.uploadIds[d.uploadId] === id);
const bakedAt = (m: any) => (m && (m.overridesBaked || m.datesBaked)) || {};
export function activeOverrides(ov: any, m: any): Map<string, OvEntry> {
  const b = bakedAt(m), out = new Map<string, OvEntry>();
  for (const [id, e] of Object.entries<any>(ov?.dates || {})) if (e && e.row && !(b[id] && b[id] >= e.at)) out.set(id, e);
  return out;
}
let overrides = new Map<string, OvEntry>();
export const overrideOf = (id: string) => overrides.get(id);

/** Read the list from the index. null = the bucket has no index/manifest.json (use meta/ instead). */
export async function readIndex(c: S3): Promise<IndexDoc[] | null> {
  const [m, fr, ov] = await Promise.all([json(c, "index/manifest.json"), json(c, "index/fresh.json"), json(c, "index/overrides.json")]);
  if (!m?.v) { manifest = null; base = new Map(); overrides = new Map(); return null; }
  manifest = m.v;
  const rows = new Map<string, IndexDoc>();
  const prev: Record<string, string> = {};
  await Promise.all([
    ...(manifest!.list || []).map(async (s: { key: string }) => { const sh = await json(c, s.key); for (const r of (sh?.v?.rows || []) as Row[]) rows.set(r[1], { row: r, preview: "" }); }),
    ...Object.values<string>(manifest!.preview || {}).map(async (k) => { const sh = await json(c, k); Object.assign(prev, sh?.v?.p || {}); }),
  ]);
  committedMax = 0;
  for (const d of rows.values()) { d.preview = prev[d.row[1]] || ""; if (d.row[0] > committedMax) committedMax = d.row[0]; }
  for (const [id, d] of Object.entries<any>(fr?.v?.docs || {})) if (d?.row && !isBaked(manifest, id, d)) rows.set(id, { row: d.row, preview: d.preview || "" });
  base = rows;
  overrides = activeOverrides(ov?.v, manifest);
  const out = new Map(rows);
  for (const [id, e] of overrides) out.set(id, { row: e.row, preview: e.preview ?? rows.get(id)?.preview ?? "" });
  return [...out.values()];
}

/* ---- tokens (same rules as the original server: norm / tokenSet / metaTokens / previewOf) */
const FOLD: Record<string, string> = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };
const norm = (s: string) => { let o = ""; for (const ch of String(s).toLowerCase()) o += FOLD[ch] || ch; return o.normalize("NFD").replace(/\p{M}/gu, ""); };
function tokenSet(s: string) {
  const out = new Set<string>();
  for (const t of norm(s).match(/[a-z0-9]+/g) || []) if (t.length <= 40 && (t.length >= 2 || /^\d+$/.test(t))) out.add(t);
  return out;
}
function metaTokens(meta: any) {
  const facts = (meta.facts || []).map((f: any) => `${f.label || ""} ${f.value || ""}`).join(" ");
  const hay = [meta.title, meta.titleDe, meta.sender, meta.summary, (meta.labels || []).join(" "), meta.date, meta.dateLabel,
    meta.ocr || (meta.ocrPages || []).join("\n"), meta.translation || (meta.translationPages || []).join("\n"), facts, (meta.notes || []).join(" ")]
    .map((x) => String(x || "")).join("\n");
  const toks = tokenSet(hay);
  const safe = [meta.title, meta.titleDe, meta.sender, meta.summary, (meta.labels || []).join(" "), meta.category, (meta.tags || []).join(" ")].map((x) => String(x || "")).join(" ");
  return { toks, sug: [...tokenSet(safe)].filter((t) => /^[a-z]{3,32}$/.test(t) && toks.has(t)) };
}
export function previewOf(meta: any) {
  let t = String(meta.summary || "").replace(/\s+/g, " ").trim();
  if (t) t = t[0].toUpperCase() + t.slice(1);
  return t.length <= 170 ? t : t.slice(0, 170).replace(/\s+\S*$/, "") + "…";
}
export const rowOf = (meta: any): Row => [meta.n, meta.id, meta.date || "", meta.title || "", meta.titleDe || "", meta.sender || "",
  Array.isArray(meta.labels) ? meta.labels : [], Number(meta.pageCount) || 0, meta.needsReview ? 1 : 0];

/** File a new document in index/fresh.json: gives it the next number n (never reused). `write(n)` stores meta. */
export async function addFresh(c: S3, meta: any, write: (n: number) => Promise<void>): Promise<void> {
  if (!manifest) { await write(meta.n || 0); return; }
  const key = c.prefix + "index/fresh.json";
  for (let i = 0; i < 6; i++) {
    const cur = await c.getMaybe(key, true, i > 0);
    let fr: Fresh | null = null; try { fr = cur ? JSON.parse(cur.text) : null; } catch { fr = null; }
    if (!fr || typeof fr.docs !== "object" || typeof fr.t !== "object") fr = { v: 1, docs: {}, t: {} };
    const drop = (id: string) => { const d = fr!.docs[id]; delete fr!.docs[id]; for (const [t, ns] of Object.entries(fr!.t)) { const k = ns.filter((n) => n !== d.n); if (k.length) fr!.t[t] = k; else delete fr!.t[t]; } };
    for (const [id, d] of Object.entries(fr.docs)) if (isBaked(manifest, id, d)) drop(id);
    const mine = fr.docs[meta.id];
    if (mine) { meta.n = mine.n; drop(meta.id); }    // filed already (an earlier try): keep its number
    else {
      let max = committedMax;
      for (const d of Object.values(fr.docs)) if (d.n > max) max = d.n;
      if (Number.isInteger(fr.hw) && fr.hw! > max) max = fr.hw!;
      meta.n = max + 1;
    }
    fr.hw = Math.max(Number(fr.hw) || 0, meta.n);
    const row = rowOf(meta);
    const { toks, sug } = metaTokens(meta);
    fr.docs[meta.id] = { n: meta.n, row, preview: previewOf(meta), at: new Date().toISOString(), uploadId: meta.uploadId, s: sug };
    for (const t of toks) { const a = fr.t[t] || (fr.t[t] = []); if (!a.includes(meta.n)) a.push(meta.n); }
    if (await c.putIf(key, JSON.stringify(fr), "application/json; charset=utf-8", cur?.etag || "")) {
      base.set(meta.id, { row, preview: previewOf(meta) });
      await write(meta.n);
      return;
    }
  }
  throw new Error("index/fresh.json kept changing; try again");
}

/** An edit: put the document's list row as it is now into index/overrides.json (only when the row changed). */
export async function overrideRow(c: S3, meta: any): Promise<void> {
  if (!manifest) return;
  const id = meta.id, now = rowOf(meta), b = base.get(id);
  const cur0 = overrides.get(id)?.row || b?.row;
  if (!cur0) return; // not in the index (yet)
  if (JSON.stringify(cur0.slice(2, 8)) === JSON.stringify(now.slice(2, 8))) return;
  const key = c.prefix + "index/overrides.json";
  for (let i = 0; i < 5; i++) {
    const cur = await c.getMaybe(key, true, i > 0);
    let ov: any = null; try { ov = cur ? JSON.parse(cur.text) : null; } catch { ov = null; }
    const act = activeOverrides(ov && ov.dates ? ov : { v: 1, dates: {} }, manifest);
    const next: { v: number; dates: Record<string, OvEntry> } = { v: 1, dates: Object.fromEntries(act) };
    const e: OvEntry = act.get(id) ? JSON.parse(JSON.stringify(act.get(id))) : { row: (b!.row.slice() as Row), orig: (b!.row[6] || []).slice(), preview: b!.preview || "", at: "" };
    if (!e.orig) e.orig = (e.row[6] || []).slice();
    e.row = [e.row[0] || now[0], id, now[2], now[3], now[4], now[5], now[6], now[7], now[8]];
    Object.assign(e, { date: now[2], title: now[3], titleDe: now[4], sender: now[5], labels: now[6] });
    e.at = new Date().toISOString();
    next.dates[id] = e;
    if (await c.putIf(key, JSON.stringify(next), "application/json; charset=utf-8", cur?.etag || "")) { overrides = new Map(Object.entries(next.dates)); return; }
  }
  throw new Error("index/overrides.json kept changing; try again");
}
