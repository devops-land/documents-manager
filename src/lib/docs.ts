/* 📁 Documents: the list in memory (read from the bucket on unlock / 🔄 Refresh) + the processing queue.
   Nothing is stored on the device. A new document's files stay in memory while it is read (OCR) and organised
   (metadata, search), then everything is written to the bucket. Edits are written to the bucket right away. */
import { useSyncExternalStore } from "react";
import { META_FIELDS, type DocMeta, type DocFile, type MetaField } from "./types";
import { getBytes, heldFile, holdFile, releaseFiles } from "./files";
import { loadAll, loadMeta, saveRemote, usedLabels, pushLabels } from "./store";
import { change } from "./userstate";
import { hub } from "./hub";
import { getSettings, ocrEngineKey } from "./settings";
import { forEachPdfPage, PDF_MAX_PAGES } from "./pdf";
import { ocrPage } from "../ocr/ocr";
import { generateField } from "../meta/llm";
import { embedDoc } from "../search/search";

let docs: DocMeta[] = [];
const listeners = new Set<() => void>();
const emit = () => { docs = [...docs]; listeners.forEach((f) => f()); };
export const errors: string[] = [];

export function useDocs(): DocMeta[] {
  return useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => docs);
}
export const allDocs = () => docs;

/* Live per-document step ("📄 Reading page 3 of 23…", "📝 Writing a title…"), shown in the document's own row;
   the top banner is kept for model downloads / loading. Cleared when the document is done. */
let progress: Record<string, string> = {};
const pls = new Set<() => void>();
function setProgress(id: string, text: string) {
  if ((progress[id] || "") === text) return;
  progress = { ...progress };
  if (text) progress[id] = text; else delete progress[id];
  pls.forEach((f) => f());
}
export const useProgress = () => useSyncExternalStore((f) => { pls.add(f); return () => pls.delete(f); }, () => progress);

/** 🔄 Refresh: read the list from the bucket. Documents still being read / uploaded here stay, even if a
    just-finished save raced this refresh and is not in the index snapshot yet. */
export async function reloadDocs() {
  const remote = await loadAll();
  if (!remote) return;
  const remoteIds = new Set(remote.map((r) => r.id));
  const mine = new Map(docs.map((d) => [d.id, d]));
  // Keep session-local docs the remote snapshot does not include yet (processing, mid-upload, or saved while loadAll ran).
  const pending = docs.filter((d) => !remoteIds.has(d.id) && (!d.legacy || saving.has(d.id) || !d.lite));
  docs = [...pending, ...remote.map((r) => { const m = mine.get(r.id); return m?.embedding ? { ...r, embedding: m.embedding } : r; })];
  emit();
}

/** The full document (meta/<id>.json, read once when it is first opened; the list only has the index row). */
const loading = new Map<string, Promise<DocMeta>>();
export function ensureFull(id: string): Promise<DocMeta | undefined> {
  const d = docs.find((x) => x.id === id);
  if (!d || !d.lite) return Promise.resolve(d);
  let p = loading.get(id);
  if (!p) {
    p = loadMeta(id).then((full) => {
      const i = docs.findIndex((x) => x.id === id);
      const next = { ...full, ...(i >= 0 && docs[i].embedding ? { embedding: docs[i].embedding } : {}) };
      if (i >= 0) { docs[i] = next; emit(); }
      return next;
    }).finally(() => loading.delete(id));
    loading.set(id, p);
  }
  return p;
}

/* write to the bucket: finished documents only, a moment after the last change */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const saving = new Set<string>(), again = new Set<string>();
let saveErr = false;
/** True until the first successful upload writes `legacy` (keeps the row in the processing list). */
export const isUploading = (d: DocMeta) => (d.status === "ready" || d.status === "error") && !d.legacy;
function persist(id: string, wait = 600) {
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(async () => {
    timers.delete(id);
    // one save per document at a time: a change made while it saves is written right after
    if (saving.has(id)) { again.add(id); return; }
    const d = docs.find((x) => x.id === id);
    if (!d || d.deleted || (d.status !== "ready" && d.status !== "error")) return;
    saving.add(id);
    const files = d.files.filter((f) => !!heldFile(d.id, f.name));
    try {
      setProgress(id, files.length > 1 ? `☁️ Uploading 0 of ${files.length}…` : "☁️ Saving…");
      const { stored, thumb } = await saveRemote(d, (done, total) => {
        setProgress(id, total > 1 ? `☁️ Uploading ${done} of ${total}…` : "☁️ Saving…");
      });
      const i = docs.findIndex((x) => x.id === id);
      if (i >= 0) { docs[i] = { ...docs[i], legacy: stored, ...(thumb ? { thumb } : {}) }; emit(); }
      if (d.labels.some((l) => !usedLabels.has(l))) { d.labels.forEach((l) => usedLabels.add(l)); void pushLabels().catch(() => {}); }
      if (saveErr) { saveErr = false; hub.setNotice(""); }
    } catch (e) {
      saveErr = true;
      hub.setNotice("❌ Could not save to the bucket: " + String((e as Error)?.message || e));
      setProgress(id, "☁️ Upload failed — open it and edit a field to retry");
    } finally {
      saving.delete(id);
      // Leave the failure badge visible; a successful save (or a retry that starts) clears it.
      if (!saveErr || again.has(id)) setProgress(id, "");
      if (again.delete(id)) persist(id, 0);
    }
  }, wait));
}

async function put(d: DocMeta, bump = true): Promise<DocMeta> {
  const next = { ...d, updatedAt: bump ? Math.max(Date.now(), d.updatedAt + 1) : d.updatedAt };
  const i = docs.findIndex((x) => x.id === d.id);
  if (i >= 0) docs[i] = next; else docs.unshift(next);
  emit();
  persist(next.id, next.legacy ? 800 : 0);
  return next;
}

const newId = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);

/** New pages as one document (photos already cropped + straightened): held in memory, read, then uploaded. */
export async function addDocument(files: { blob: Blob; name: string; kind: DocFile["kind"] }[]): Promise<DocMeta> {
  const id = newId();
  const metaFiles: DocFile[] = [];
  for (const f of files) {
    holdFile(id, f.name, f.blob);
    metaFiles.push({ name: f.name, kind: f.kind, type: f.blob.type || (f.kind === "pdf" ? "application/pdf" : "image/jpeg"), bytes: f.blob.size });
  }
  const now = Date.now();
  const d = await put({
    id, createdAt: now, updatedAt: now, title: "", sender: "", date: "", labels: [], files: metaFiles,
    ocrPages: [], status: "queued",
  }, false);
  enqueue(id, "all");
  return d;
}

export async function updateDoc(id: string, patch: Partial<DocMeta>) {
  const d = await ensureFull(id);
  if (!d) return;
  await put({ ...d, ...patch });
}

/** 🗑️ Delete: move to the shared Trash (state/user.json). A document not uploaded yet is just dropped. */
export async function removeDoc(id: string) {
  const d = docs.find((x) => x.id === id);
  if (!d) return;
  if (d.legacy) { await change({ op: "trash", id, labels: d.labels }); return; }
  clearTimeout(timers.get(id));
  releaseFiles(id);
  docs = docs.filter((x) => x.id !== id);
  emit();
}

/* ---------- queue */
type Job = { id: string; what: "all" | "ocr" | "meta" };
const queue: Job[] = [];
let running = false;

export function enqueue(id: string, what: Job["what"]) {
  if (!queue.some((j) => j.id === id && j.what === what)) queue.push({ id, what });
  hub.setQueued(queue.length);
  void pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      if (hub.get().downloading) {
        setProgress(queue[0].id, "⏸️ Waiting for models to finish downloading…");
        await hub.waitForDownloads();
      }
      const job = queue.shift()!;
      hub.setQueued(queue.length);
      try {
        await process(job);
      } catch (e) {
        const d = docs.find((x) => x.id === job.id);
        if (d) await put({ ...d, status: "error", error: String((e as Error)?.message || e) });
      } finally {
        setProgress(job.id, "");
      }
    }
  } finally {
    running = false;
    hub.setQueued(0);
  }
}

async function process(job: Job) {
  let d = await ensureFull(job.id);
  if (!d || d.deleted) return;
  if (job.what !== "meta") d = await readPages(d, job.what === "ocr");
  if (job.what !== "ocr" || !d.title) d = await extractMeta(d);
  try {
    setProgress(d.id, "🔍 Adding to search…");
    d = await put({ ...d, embedding: await embedDoc(d) });
  } catch (e) {
    errors.push("search: " + String((e as Error)?.message || e));
  }
  await put({ ...d, status: "ready" }); // keeps notes from reading / organising (e.g. a field that failed)
}

/** 📄 OCR the first N pages (Settings → 📄 Pages to read). */
async function readPages(d: DocMeta, again: boolean): Promise<DocMeta> {
  const limit = getSettings().ocrPages;
  const engine = ocrEngineKey();
  d = await put({ ...d, status: "reading", ...(again ? { ocrPrev: d.ocrPages } : {}) });
  const pages: string[] = [];
  const errs: string[] = [];
  let used = engine;
  let pageNo = 0;
  const read = async (bmp: ImageBitmap, total: number) => {
    pageNo++;
    setProgress(d.id, `📄 Reading page ${pageNo} of ${Math.min(total, limit)}…`);
    const r = await ocrPage(bmp, used);
    if (r.error) errs.push(r.error);
    used = r.engine; // after a fallback, the rest of the document is read with tiny
    pages.push(r.text);
  };
  let pageCount = 0;
  const added: DocFile[] = [];
  // page images when there are any (smaller to fetch), else the PDF
  const images = d.files.filter((f) => f.kind === "image");
  const src = images.length ? images : d.files.filter((f) => f.kind === "pdf");
  for (const f of src) {
    const bytes = await getBytes(d, f);
    if (f.kind === "pdf") {
      // like the original app: every page becomes a page image (page-N.webp, so the document shows all its pages);
      // a page with its own text uses it, a scanned page within 📄 Pages to read is OCR'd, later pages get no text
      pageCount += await forEachPdfPage(bytes, PDF_MAX_PAGES, async (bmp, i, total, text) => {
        setProgress(d.id, `📄 Page ${i + 1} of ${Math.min(total, PDF_MAX_PAGES)}…`);
        const name = `page-${added.length + 1}.webp`;
        const img = await pageImage(bmp);
        holdFile(d.id, name, img);
        added.push({ name, kind: "image", type: img.type, bytes: img.size });
        if (text.replace(/\s/g, "").length >= 25) { pages.push(text); bmp.close(); }
        else if (pageNo < limit) await read(bmp, Math.min(total, limit));
        else { pages.push(text); bmp.close(); }      // beyond 📄 Pages to read: whatever text the page has
      });
    } else {
      if (pageNo >= limit) { pageCount++; continue; }
      pageCount++;
      const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: f.type }));
      await read(bmp, Math.min(images.length, limit));
    }
  }
  const files = added.length ? [...d.files.filter((f) => f.kind === "pdf"), ...added] : d.files;
  return put({ ...d, files, ocrPages: pages, ocrEngine: used, pageCount: Math.max(pageCount, images.length, added.length, 1), status: "metadata", error: errs.length ? errs.join(" · ").slice(0, 600) : undefined });
}

/** A page image to store (long side ≤ 1,800 px, WebP, else JPEG), like the original app's page-N.webp. */
async function pageImage(bmp: ImageBitmap): Promise<Blob> {
  const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const w = await c.convertToBlob({ type: "image/webp", quality: 0.82 });
  return w.type === "image/webp" ? w : c.convertToBlob({ type: "image/jpeg", quality: 0.86 });
}

const FIELD_LABEL: Record<MetaField, string> = { title: "📝 Writing a title", from: "📨 Finding the sender", date: "📅 Finding the date", labels: "🏷️ Picking labels" };

/** 🧾 Metadata: each field from its own model; empty when the model does not deliver. */
async function extractMeta(d: DocMeta, only?: MetaField): Promise<DocMeta> {
  if (!d.ocrPages.some((p) => p.trim())) return d;
  const metaBy = { ...(d.metaBy || {}) };
  const out: Partial<DocMeta> = {};
  const failed: string[] = [];
  for (const f of only ? [only] : META_FIELDS) {
    // never overwrite what the user typed
    if (!only && metaBy[f] === "") continue;
    setProgress(d.id, FIELD_LABEL[f] + "…");
    try {
      const r = await generateField(f, d.ocrPages);
      if (f === "title" && r.title) out.title = r.title;
      if (f === "from" && r.sender) out.sender = r.sender;
      if (f === "date" && r.date) out.date = r.date;
      if (f === "labels" && r.labels?.length) out.labels = r.labels;
      metaBy[f] = r.model;
    } catch (e) {
      const msg = FIELD_LABEL[f].split(" ")[0] + " " + String((e as Error)?.message || e).slice(0, 200);
      errors.push(msg); failed.push(msg);
    }
  }
  // a field that failed is shown on the document (it used to be dropped silently)
  return put({ ...d, ...out, metaBy, ...(failed.length ? { error: [d.error, ...failed].filter(Boolean).join(" · ").slice(0, 600) } : {}) });
}

/** 🔄 next to a field: generate again, asking for a different answer than the current one. */
export async function regenerate(id: string, f: MetaField): Promise<void> {
  const d = await ensureFull(id);
  if (!d) return;
  const cur = f === "title" ? d.title : f === "from" ? d.sender : f === "date" ? d.date : d.labels.join(", ");
  setProgress(id, FIELD_LABEL[f] + "…");
  try {
    const r = await generateField(f, d.ocrPages, cur ? [cur] : undefined);
    const patch: Partial<DocMeta> = { metaBy: { ...(d.metaBy || {}), [f]: r.model } };
    if (f === "title") patch.title = r.title || d.title;
    if (f === "from") patch.sender = r.sender || d.sender;
    if (f === "date") patch.date = r.date || d.date;
    if (f === "labels") patch.labels = r.labels?.length ? r.labels : d.labels;
    await updateDoc(id, patch);
  } finally {
    setProgress(id, "");
  }
}
