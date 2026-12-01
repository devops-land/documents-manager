/* 🗂️ Bucket storage format (shared with the original server version of Documents Manager, so both can use the same
   bucket). See README → "Storage format".

     meta/<id>.json          one JSON per document (fields below)
     files/<id>/original.pdf the PDF, when there is one
     files/<id>/page-N.webp  page images (page-N.jpg / .png also accepted)
     files/<id>/thumb.webp   optional thumbnail (kept, not used here)
     state/user.json         { trash: {<id>: {at, labels}}, purged: {…}, read, pinned, archived, … }
     config/labels.json      { v: 1, labels: {<name>: <emoji>}, updatedAt }

   meta/<id>.json fields used here: id, title, sender, date (YYYY-MM-DD), dateLabel, labels, labelEmojis, category,
   tags, ocrPages (text per page), ocr (old single-string text), ocrPrev {at, ocrPages}, ocrEngine, files
   {pdf, thumb, pages[]}, pageCount, createdAt / updatedAt (ISO 8601), trashedAt. Every other field is kept as is. */
import type { DocFile, DocMeta } from "./types";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,120}$/;

const ms = (v: unknown, def: number) => {
  const t = typeof v === "number" ? v : Date.parse(String(v || ""));
  return Number.isFinite(t) && t > 0 ? t : def;
};
const typeOf = (n: string) => (/\.pdf$/i.test(n) ? "application/pdf" : /\.webp$/i.test(n) ? "image/webp" : /\.png$/i.test(n) ? "image/png" : "image/jpeg");
const base = (k: string) => k.split("/").pop() || k;

/** Stored JSON → this app's document. `sizes` = object sizes from the bucket listing (by key). */
export function fromStored(m: Record<string, any>, sizes: Map<string, number>, _trashed = false): DocMeta {
  const lf = (m.files || {}) as { pdf?: string; pages?: string[]; thumb?: string };
  const keys: string[] = [...(lf.pdf ? [lf.pdf] : []), ...(Array.isArray(lf.pages) ? lf.pages : [])];
  const files: DocFile[] = keys.map((k) => ({ name: base(k), kind: /\.pdf$/i.test(k) ? "pdf" : "image", type: typeOf(k), bytes: sizes.get(k) || 0, key: k }));
  const ocrPages = Array.isArray(m.ocrPages) && m.ocrPages.length ? m.ocrPages.map((p: unknown) => String(p || "")) : m.ocr ? [String(m.ocr)] : [];
  const created = ms(m.createdAt, Date.now());
  const labels: string[] = Array.isArray(m.labels) ? m.labels.filter((l: unknown) => typeof l === "string") : m.category && m.category !== "Other" ? [m.category, ...(m.tags || [])] : [];
  return {
    id: String(m.id),
    createdAt: created,
    updatedAt: Math.max(created, ms(m.updatedAt, created)),
    deleted: false,
    title: String(m.title || ""),
    sender: String(m.sender || ""),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(m.date || "")) ? m.date : "",
    labels,
    files,
    pageCount: Number(m.pageCount) || files.length,
    ...(lf.thumb ? { thumb: String(lf.thumb) } : {}),
    ocrPages,
    ...(Array.isArray(m.ocrPrev?.ocrPages) ? { ocrPrev: m.ocrPrev.ocrPages.map(String) } : {}),
    ...(m.ocrEngine ? { ocrEngine: String(m.ocrEngine) } : {}),
    status: "ready",
    metaBy: { title: "stored", from: "stored", date: "stored", labels: "stored" },
    legacy: m,
  };
}

/** This app's document → stored JSON. Starts from the last synced JSON so unknown fields survive. */
export function toStored(d: DocMeta, emojiOf: (label: string) => string): Record<string, unknown> {
  const prev = (d.legacy || {}) as Record<string, any>;
  const key = (f: DocFile) => f.key || `files/${d.id}/${f.name}`;
  const pdf = d.files.find((f) => f.kind === "pdf");
  const pages = d.files.filter((f) => f.kind === "image").map(key);
  const files: Record<string, unknown> = { ...(prev.files || {}) };
  if (pdf) files.pdf = key(pdf); else delete files.pdf;
  files.pages = pages;
  if (d.thumb) files.thumb = d.thumb;
  const [y, mo, da] = d.date ? d.date.split("-").map(Number) : [];
  const out: Record<string, unknown> = {
    n: 0, titleDe: "", summary: "", translation: "", facts: [], notes: [], ocrRotations: [], ocrEngines: [],
    source: "app", needsReview: false, filedBy: "app",
    ...prev,
    id: d.id,
    title: d.title,
    sender: d.sender,
    date: d.date,
    dateLabel: d.date ? `${da} ${MONTHS[mo - 1]} ${y}` : "",
    labels: d.labels,
    category: d.labels[0] || "Other",
    tags: d.labels.slice(1),
    labelEmojis: Object.fromEntries(d.labels.map((l) => [l, emojiOf(l)])),
    ocrPages: d.ocrPages,
    ocrEngine: d.ocrEngine || prev.ocrEngine || "",
    files,
    pageCount: d.pageCount || pages.length || 1,
    createdAt: prev.createdAt || new Date(d.createdAt).toISOString(),
    updatedAt: new Date(d.updatedAt).toISOString(),
  };
  delete out.ocr; // per-page text replaces the old single string
  if (d.ocrPrev) out.ocrPrev = { ...(prev.ocrPrev || {}), at: prev.ocrPrev?.at || new Date(d.updatedAt).toISOString(), ocrPages: d.ocrPrev };
  return out;
}
