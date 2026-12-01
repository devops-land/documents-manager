/* 📎 Files straight from the bucket, like the original server version: page images, PDFs and thumbnails are fetched
   when shown and live only in memory (object URLs) — nothing is stored on the device.
   Files of a document just scanned or uploaded are held in memory until they are saved to the bucket. */
import { S3 } from "./s3";
import { currentKeys } from "./vault";
import { getSettings } from "./settings";
import type { DocFile, DocMeta } from "./types";

export function s3(): S3 | null {
  const keys = currentKeys();
  const s = getSettings().s3;
  if (!keys || !s.endpoint.trim() || !s.bucket.trim()) return null;
  return new S3(s, keys);
}
export const storageConfigured = () => { const s = getSettings().s3; return !!s.endpoint.trim() && !!s.bucket.trim(); };
export const fileKey = (d: DocMeta, f: DocFile) => f.key || `files/${d.id}/${f.name}`;

/* new documents' files, until they are uploaded */
const held = new Map<string, Blob>();
export const holdFile = (id: string, name: string, b: Blob) => held.set(id + "/" + name, b);
export const heldFile = (id: string, name: string) => held.get(id + "/" + name) || null;
export const releaseFiles = (id: string) => { for (const k of [...held.keys()]) if (k.startsWith(id + "/")) held.delete(k); };

const inflight = new Map<string, Promise<Blob>>();
/** A file of a document: held in memory (new, not uploaded yet), else from the bucket. */
export async function getFile(d: DocMeta, f: DocFile): Promise<Blob> {
  const mine = heldFile(d.id, f.name);
  if (mine) return mine;
  const key = fileKey(d, f);
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const c = s3();
      if (!c) throw new Error(currentKeys() ? "☁️ Set up ☁️ Storage in ⚙️ Settings to open this file." : "🔒 Unlock to open this file.");
      return new Blob([await c.get(c.prefix + key)], { type: f.type });
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}
export async function getBytes(d: DocMeta, f: DocFile): Promise<Uint8Array> {
  return new Uint8Array(await (await getFile(d, f)).arrayBuffer());
}

/* 🖼️ Thumbnails: files/<id>/thumb.webp when there is one, else the first page image (or first PDF page) made small.
   Kept as object URLs for this session only. A few at a time, only for rows on screen. */
const thumbUrls = new Map<string, string>();
const thumbWait = new Map<string, Promise<string | null>>();
let active = 0;
const waiters: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 4) await new Promise<void>((r) => waiters.push(r));
  active++;
  try { return await fn(); } finally { active--; waiters.shift()?.(); }
}
async function shrink(b: Blob, px = 240): Promise<Blob> {
  const bmp = await createImageBitmap(b);
  const s = Math.min(1, px / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * s)), Math.max(1, Math.round(bmp.height * s)));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const w = await c.convertToBlob({ type: "image/webp", quality: 0.8 });
  return w.type === "image/webp" ? w : c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
}
async function pdfThumb(bytes: Uint8Array): Promise<Blob | null> {
  const { forEachPdfPage } = await import("./pdf");
  let out: Blob | null = null;
  await forEachPdfPage(bytes, 1, async (bmp) => {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext("2d")!.drawImage(bmp, 0, 0); bmp.close();
    out = await shrink(await c.convertToBlob({ type: "image/png" }));
  });
  return out;
}
/** A small thumbnail from a document's first page (uploaded as thumb.webp for new documents). */
export async function makeThumb(d: DocMeta): Promise<Blob | null> {
  const img = d.files.find((f) => f.kind === "image");
  if (img) return shrink(await getFile(d, img));
  const pdf = d.files.find((f) => f.kind === "pdf");
  return pdf ? pdfThumb(await getBytes(d, pdf)) : null;
}
export function thumbUrlNow(id: string) { return thumbUrls.get(id) || null; }
export function thumbUrl(d: DocMeta): Promise<string | null> {
  const have = thumbUrls.get(d.id);
  if (have) return Promise.resolve(have);
  let p = thumbWait.get(d.id);
  if (p) return p;
  p = slot(async () => {
    let b: Blob | null = null;
    const c = s3();
    if (d.thumb && c) { try { b = await c.get(c.prefix + d.thumb); } catch { b = null; } }
    if (!b) b = await makeThumb(d).catch(() => null);
    if (!b) return null;
    const u = URL.createObjectURL(b);
    thumbUrls.set(d.id, u);
    return u;
  }).finally(() => thumbWait.delete(d.id));
  thumbWait.set(d.id, p);
  return p;
}
export function setThumb(id: string, b: Blob) {
  const old = thumbUrls.get(id); if (old) URL.revokeObjectURL(old);
  thumbUrls.set(id, URL.createObjectURL(b));
}
