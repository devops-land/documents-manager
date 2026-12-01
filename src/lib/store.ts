/* ☁️ Storage: the app works directly on an S3-compatible bucket, in the original server version's format
   (lib/storageformat.ts, lib/liveindex.ts, README → "Storage format"). Nothing is synced to or kept on the device:
   - 🔄 Refresh (and unlocking) reads the list index (index/manifest.json + its list/preview shards, index/fresh.json,
     index/overrides.json), plus state/user.json, settings.json, config/labels.json and index/search-embeddings.bin.
     A bucket without index/manifest.json is read from meta/<id>.json instead (in parallel).
   - meta/<id>.json is read when a document is opened (lib/docs.ts → ensureFull).
   - Saving uploads new files (and a thumb.webp), writes meta/<id>.json (keeping every field this app does not know),
     and files the list row in index/fresh.json (new) or index/overrides.json (edits).
     Nothing is ever deleted: 🗑️ Delete adds it to the shared Trash in state/user.json. */
import { useSyncExternalStore } from "react";
import { S3 } from "./s3";
import { getSettings, updateSettings } from "./settings";
import { fileKey, getFile, heldFile, makeThumb, releaseFiles, s3, setThumb, storageConfigured } from "./files";
import { fromStored, ID_RE, toStored } from "./storageformat";
import { flush } from "./userstate";
import { pullShared, pushShared } from "./sharedsettings";
import { addVectors, loadVectors } from "../search/vectors";
import type { DocMeta } from "./types";
import { addFresh, overrideOf, overrideRow, readIndex, type IndexDoc } from "./liveindex";

export { storageConfigured };
export interface StoreStatus { running: boolean; text: string; error?: string; last?: number }
let status: StoreStatus = { running: false, text: "" };
const listeners = new Set<() => void>();
const set = (s: Partial<StoreStatus>) => { status = { ...status, ...s }; listeners.forEach((f) => f()); };
export const useStore = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => status);

const typeOf = (n: string) => (/\.pdf$/i.test(n) ? "application/pdf" : /\.webp$/i.test(n) ? "image/webp" : /\.png$/i.test(n) ? "image/png" : /\.jpe?g$/i.test(n) ? "image/jpeg" : "application/octet-stream");
const emojiOf = (l: string) => getSettings().labels.find((x) => x.name === l)?.emoji || "🏷️";
function client(): S3 {
  const c = s3();
  if (!c) throw new Error(storageConfigured() ? "🔒 Unlock first." : "☁️ Set up ☁️ Storage in ⚙️ Settings first.");
  return c;
}

/** Read all documents from the bucket. Returns null when storage is not set up / locked. */
export async function loadAll(): Promise<DocMeta[] | null> {
  const c = s3(); if (!c) return null;
  set({ running: true, text: "🔄 Loading…", error: undefined });
  const errors: string[] = [];
  // in the background (the list does not wait): settings, labels, search index — errors still show in the status
  const bg = (p: Promise<unknown>, what: string) => p.catch((e) => {
    const msg = `${what}: ${(e as Error).message}`;
    set({ error: [status.error, msg].filter(Boolean).join("\n") });
  });
  void bg(pushShared().then(() => pullShared()), "settings");
  void bg(syncLabels(c), "labels");
  void bg(loadVectors(), "search index");
  try {
    // the list needs only the index + state/user.json: start both at once
    const [idx] = await Promise.all([readIndex(c), flush().catch((e) => { errors.push((e as Error).message); })]);
    if (idx) {
      set({ text: "", error: errors.slice(0, 5).join("\n") || undefined, last: Date.now() });
      return idx.map(liteDoc);
    }
    const metas = (await c.list(`${c.prefix}meta/`))
      .map((o) => /^meta\/(.+)\.json$/.exec(o.key.slice(c.prefix.length))?.[1] || "")
      .filter((id) => ID_RE.test(id));
    const out: DocMeta[] = [];
    let i = 0;
    const worker = async () => {
      while (i < metas.length) {
        const id = metas[i++];
        try { out.push(fromStored(JSON.parse(await (await c.get(`${c.prefix}meta/${id}.json`)).text()), new Map())); }
        catch (e) { errors.push(`${id}: ${(e as Error).message}`); }
        if (out.length % 25 === 0) set({ text: `🔄 Loading… ${out.length} of ${metas.length}` });
      }
    };
    await Promise.all(Array.from({ length: 12 }, worker));
    set({ text: "", error: errors.slice(0, 5).join("\n") || undefined, last: Date.now() });
    return out;
  } catch (e) {
    set({ text: "❌ Could not load from the bucket", error: (e as Error).message });
    return null;
  } finally {
    set({ running: false });
  }
}

/** A list row → a document with only the list fields (lite: the rest is read when it is opened). */
function liteDoc({ row, preview }: IndexDoc): DocMeta {
  const [n, id, date, title, titleDe, sender, labels, pageCount, needsReview] = row;
  return {
    id, createdAt: 0, updatedAt: 0, deleted: false, title: title || "", sender: sender || "", date: date || "",
    labels: Array.isArray(labels) ? labels : [], files: [], pageCount: pageCount || 0, thumb: `files/${id}/thumb.webp`,
    ocrPages: [], status: "ready", metaBy: { title: "stored", from: "stored", date: "stored", labels: "stored" },
    legacy: { n, titleDe, summary: preview, needsReview: !!needsReview }, lite: true,
  };
}

/** The full meta/<id>.json (with any pending index edit applied, like the original server does). */
export async function loadMeta(id: string): Promise<DocMeta> {
  const c = client();
  const m = JSON.parse(await (await c.get(`${c.prefix}meta/${id}.json`)).text());
  const e = overrideOf(id);
  if (e) {
    if (typeof e.title === "string") { m.title = e.title; m.titleDe = e.titleDe || ""; }
    if (typeof e.sender === "string") m.sender = e.sender;
    if (typeof e.date === "string" && e.date) m.date = e.date;
    if (Array.isArray(e.labels)) m.labels = e.labels;
  }
  return fromStored(m, new Map());
}

/** Save one document to the bucket: new files (+ thumb.webp), then meta/<id>.json. Returns the stored JSON.
    `onFile` reports upload progress for large multi-page documents (done/total among held files). */
export async function saveRemote(d: DocMeta, onFile?: (done: number, total: number) => void): Promise<{ stored: Record<string, unknown>; thumb?: string }> {
  const c = client();
  if (d.lite) throw new Error("document not loaded");
  const uploads = d.files.filter((f) => !!heldFile(d.id, f.name));
  let done = 0;
  for (const f of uploads) {
    const b = heldFile(d.id, f.name)!;
    await c.put(c.prefix + fileKey(d, f), b, typeOf(f.name));
    onFile?.(++done, uploads.length);
  }
  let thumb = d.thumb;
  if (!thumb) {
    const t = await makeThumb(d).catch(() => null);
    if (t && t.type === "image/webp") {
      thumb = `files/${d.id}/thumb.webp`;
      await c.put(c.prefix + thumb, t, "image/webp");
      setThumb(d.id, t);
    }
  }
  const isNew = !d.legacy;
  const stored = toStored({ ...d, thumb }, emojiOf);
  const writeMeta = () => c.put(`${c.prefix}meta/${d.id}.json`, JSON.stringify(stored), "application/json; charset=utf-8");
  if (isNew) {
    stored.uploadId = "app-" + d.id; stored.filedBy = "app";
    await addFresh(c, stored, async () => { await writeMeta(); });
  } else {
    await writeMeta();
    await overrideRow(c, stored).catch((e) => console.warn("overrides:", e));
  }
  releaseFiles(d.id);
  if (d.embedding) void addVectors([{ ...d, legacy: stored }]).catch(() => {});
  return { stored, thumb };
}

/** Merge labels with config/labels.json: add the registry's labels here, and labels documents use there. */
async function syncLabels(c: S3) {
  const key = `${c.prefix}config/labels.json`;
  for (let i = 0; i < 5; i++) {
    const cur = await c.getMaybe(key, true, i > 0);
    let raw: Record<string, unknown> = {}, reg: Record<string, string> = {};
    try { raw = cur ? JSON.parse(cur.text) || {} : {}; reg = (raw.labels as Record<string, string>) || {}; } catch { raw = {}; reg = {}; }
    const mine = getSettings().labels;
    const missingHere = Object.entries(reg).filter(([n]) => !mine.some((l) => l.name === n));
    if (missingHere.length) updateSettings((x) => ({ labels: [...x.labels, ...missingHere.map(([name, emoji]) => ({ name, emoji: emoji || "🏷️" }))] }));
    const missingThere = mine.filter((l) => !(l.name in reg) && usedLabels.has(l.name));
    if (!missingThere.length) return;
    const labels = { ...reg, ...Object.fromEntries(missingThere.map((l) => [l.name, l.emoji])) };
    if (await c.putIf(key, JSON.stringify({ v: 1, ...raw, labels, updatedAt: new Date().toISOString() }), "application/json; charset=utf-8", cur?.etag || "")) return;
  }
}
/** Labels put on documents in this session (only these are added to the shared registry). */
export const usedLabels = new Set<string>();
export async function pushLabels() { const c = s3(); if (c) await syncLabels(c); }

/** ✅ Test: one list request. */
export async function testConnection(): Promise<string> {
  const c = client();
  await c.list(`${c.prefix}meta/`);
  return "✅ Connected";
}
export { getFile };
