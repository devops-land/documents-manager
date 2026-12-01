/* 🔍 Search: meaning only (embeddings). Vectors live in index/search-embeddings.bin (search/vectors.ts). */
import { SEARCH_BY_KEY, type SearchModel } from "../lib/catalog";
import { hub } from "../lib/hub";
import { getSettings } from "../lib/settings";
import type { DocMeta } from "../lib/types";

const EMBED_CHARS = 2000;

let w: Worker | null = null;
let seq = 0;
let loadedKey = "";
let idleT: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; dl?: string; files?: Map<string, number> }>();
let pins = 0;
/** Keep the search model loaded (🔁 Rebuild search index): idle / prefetch / make-room unloads wait until released. */
export function holdSearch() { pins++; let done = false; return () => { if (!done) { done = true; pins--; } }; }
function fail(msg: string) {
  try { w?.terminate(); } catch { /* ignore */ }
  w = null; loadedKey = ""; loading = null;
  for (const p of pending.values()) { if (p.dl) hub.downloadDone(p.dl); p.reject(new Error(msg)); }
  pending.clear();
  hub.setUnloaded("search");
}

function call<T>(msg: Record<string, unknown>, dl?: { id: string; name: string }): Promise<T> {
  if (!w) {
    w = new Worker(new URL("./embed.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (ev) => {
      const m = ev.data || {};
      const p = pending.get(m.id);
      if (!p) return;
      if (m.progress) {
        // Hugging Face's CDN often hides Content-Length: then use the model's known size as the total
        if (p.dl && m.progress.loaded != null) {
          const f = (p.files ||= new Map<string, number>());
          f.set(String(m.progress.file || ""), Number(m.progress.loaded) || 0);
          let l = 0; for (const v of f.values()) l += v;
          const t = Math.max(model().bytes || 0, Number(m.progress.total) || 0, l + 1);
          hub.downloadProgress(p.dl, model().name, l, t);
        }
        return;
      }
      pending.delete(m.id);
      if (p.dl) hub.downloadDone(p.dl);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    };
    w.onerror = (e) => { e.preventDefault?.(); fail("The search model stopped (" + (e.message || "worker error, maybe out of memory") + ")."); };
    w.onmessageerror = () => fail("The search model sent a message that could not be read.");
  }
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject, dl: dl?.id });
    w!.postMessage({ id, ...msg });
  });
}

async function unload(force = false) {
  if ((pins > 0 || pending.size > 0 || loading) && !force) return; // in use (rebuild, a search, a load): unload later
  clearTimeout(idleT);
  try { w?.terminate(); } catch { /* ignore */ }
  w = null; loadedKey = ""; loading = null;
  for (const p of pending.values()) { if (p.dl) hub.downloadDone(p.dl); p.reject(new Error("search model unloaded")); }
  pending.clear();
  hub.setUnloaded("search");
}
hub.register("search", () => unload());

const model = (): SearchModel => SEARCH_BY_KEY[getSettings().searchModel];

/** Playwright / unit-test hook: when set, skip the real embedding worker and return these vectors. */
declare global {
  interface Window {
    __DM_E2E_EMBED__?: (text: string, kind: "query" | "passage") => Float32Array;
  }
}
const e2eEmbed = () => (typeof window !== "undefined" ? window.__DM_E2E_EMBED__ : undefined);

let loading: Promise<SearchModel> | null = null;
/** Load the selected search model once; concurrent callers (startup download, rebuild, a search) share one load. */
export function ensure(): Promise<SearchModel> {
  const m = model();
  if (e2eEmbed()) {
    loadedKey = m.key;
    hub.setLoaded("search", m.key, m.name, "ready");
    return Promise.resolve(m);
  }
  if (loadedKey === m.key && w) return Promise.resolve(m);
  if (loading) return loading.then(() => ensure());
  loading = (async () => {
    await hub.makeRoom("search");
    hub.setLoaded("search", m.key, m.name, "loading");
    try {
      // Prefer same-origin /models/hf/ when the build shipped the weights; otherwise Hugging Face.
      // Missing local files used to return the SPA HTML → "Unexpected token '<' … is not valid JSON".
      let remoteHost = getSettings().sources.huggingFace;
      if (m.bundled && typeof location !== "undefined") {
        const localBase = new URL("/models/hf/", location.origin).href;
        const probe = new URL(`${m.hf}/resolve/main/config.json`, localBase).href;
        try {
          const r = await fetch(probe, { method: "GET", cache: "no-cache" });
          const ct = r.headers.get("content-type") || "";
          const head = r.ok ? (await r.clone().text()).slice(0, 32) : "";
          if (r.ok && !/html/i.test(ct) && !/^\s*</.test(head)) remoteHost = localBase;
        } catch { /* use Hugging Face */ }
      }
      // Drop SPA-HTML entries that transformers.js may have cached earlier under this model id.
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
      await call({ type: "init", hf: m.hf, dtype: m.dtype, pooling: m.pooling, remoteHost }, { id: "search-" + m.key, name: m.name });
    } catch (e) {
      await unload(true);
      throw e;
    }
    loadedKey = m.key;
    hub.setLoaded("search", m.key, m.name, "ready");
    return m;
  })().finally(() => { loading = null; });
  return loading;
}

async function embed(texts: string[], kind: "query" | "passage"): Promise<{ model: SearchModel; rows: Float32Array[] }> {
  clearTimeout(idleT);
  const m = await ensure();
  const stub = e2eEmbed();
  if (stub) return { model: m, rows: texts.map((t) => stub(t, kind)) };
  const pre = kind === "query" ? m.prefixQuery : m.prefixPassage;
  const rows = await call<Float32Array[]>({ type: "embed", texts: texts.map((t) => pre + t) });
  idleT = setTimeout(() => void unload(), hub.idleMs());
  return { model: m, rows };
}

/* Passage text, exactly as the original app builds it, so vectors from both are comparable:
   title, original title, sender, labels, date, date label, summary and up to 1,800 characters of the first pages. */
function fitPages(pages: string[], n: number, budget = 1800): string {
  const ps = pages.slice(0, n).map((p) => String(p || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const total = ps.reduce((a, p) => a + p.length, 0);
  if (total <= budget) return ps.join("\n\n");
  const take = ps.map(() => 0);
  take[0] = Math.min(ps[0].length, Math.floor(budget / 2));
  let left = budget - take[0], open = ps.map((_, i) => i).filter((i) => ps[i].length > take[i]);
  while (left > ps.length && open.length) {
    const share = Math.max(1, Math.floor(left / open.length));
    for (const i of open) { const add = Math.min(share, ps[i].length - take[i], left); take[i] += add; left -= add; if (left <= 0) break; }
    open = open.filter((i) => ps[i].length > take[i]);
  }
  return ps.map((p, i) => p.slice(0, take[i])).filter(Boolean).join("\n\n");
}
export function docText(d: DocMeta): string {
  const L = (d.legacy || {}) as Record<string, unknown>;
  return [d.title, L.titleDe, d.sender, d.labels.join(", "), d.date, L.dateLabel, L.summary, fitPages(d.ocrPages, getSettings().ocrPages)]
    .filter(Boolean).join("\n").replace(/\s+/g, " ").slice(0, EMBED_CHARS);
}
/** Embed texts with the selected search model (batches of 8). */
export async function embedTexts(texts: string[], kind: "query" | "passage"): Promise<{ model: SearchModel; rows: Float32Array[] }> {
  const rows: Float32Array[] = [];
  let m = model();
  for (let i = 0; i < texts.length; i += 8) { const r = await embed(texts.slice(i, i + 8), kind); m = r.model; rows.push(...r.rows); }
  return { model: m, rows };
}

const toB64 = (f: Float32Array) => {
  const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromB64 = (b: string) => {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return new Float32Array(u.buffer);
};

export async function embedDoc(d: DocMeta): Promise<DocMeta["embedding"]> {
  const { model: m, rows } = await embed([docText(d)], "passage");
  return { model: m.key, dim: rows[0].length, b64: toB64(rows[0]) };
}

export interface Hit {
  doc: DocMeta;
  score: number;
  snippet: string;
  how: "words" | "meaning";
}

/** 🧠 Meaning search only: the query against index/search-embeddings.bin (+ documents embedded here
    since the last rebuild), with the same floor / span / z-score rules. */
export async function search(query: string, docs: DocMeta[]): Promise<Hit[]> {
  if (!query.trim()) return [];
  const { semantic } = await import("./vectors");
  const byId = new Map(docs.map((d) => [d.id, d]));
  const res = await semantic(query.trim(), docs);
  return res.filter((r) => byId.has(r.id)).map((r) => ({ doc: byId.get(r.id)!, score: r.cos, snippet: "", how: "meaning" as const }));
}

export const unloadSearch = () => unload();
export async function prefetchSearch() {
  await ensure();
}
