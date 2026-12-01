/* ⚙️ Shared settings in the bucket: `settings.json`, the same file and shape the original server version uses:
     { v: 2, models: {phone, laptop}, titlePrompt, fromPrompt, datePrompt, labelsPrompt, searchModel, ocrEngine,
       ocr: {phone, laptop}, ocrPages, metaModels: {title, from, date, labels}, metaPages }
   Read on unlock and on every 🔄 Refresh, so every device uses the same models, prompts and page limits.
   Only fields changed on this device are written back (read-modify-write with If-Match); every other field — and
   values this app does not know, e.g. a model it has no build for — stays exactly as it was.
   Never shared: S3 endpoint / bucket / keys, model sources, labels (those live in config/labels.json). */
import { s3 } from "./files";
import { getSettings, onSettings, updateSettings, type Settings } from "./settings";

type Field = { path: string[]; get: (s: Settings) => unknown; set: (s: Settings, v: any) => void };
const F = (path: string, get: (s: Settings) => unknown, set: (s: Settings, v: any) => void): Field => ({ path: path.split("."), get, set });
const FIELDS: Field[] = [
  F("ocr.phone", (s) => s.ocr.phone, (s, v) => { s.ocr.phone = v; }),
  F("ocr.laptop", (s) => s.ocr.laptop, (s, v) => { s.ocr.laptop = v; }),
  F("ocrPages", (s) => s.ocrPages, (s, v) => { s.ocrPages = v; }),
  F("metaPages", (s) => s.metaPages, (s, v) => { s.metaPages = v; }),
  F("metaModels.title", (s) => s.metaModels.title, (s, v) => { s.metaModels.title = v; }),
  F("metaModels.from", (s) => s.metaModels.from, (s, v) => { s.metaModels.from = v; }),
  F("metaModels.date", (s) => s.metaModels.date, (s, v) => { s.metaModels.date = v; }),
  F("metaModels.labels", (s) => s.metaModels.labels, (s, v) => { s.metaModels.labels = v; }),
  F("searchModel", (s) => s.searchModel, (s, v) => { s.searchModel = v; }),
  F("titlePrompt", (s) => s.prompts.title, (s, v) => { s.prompts.title = v; }),
  F("fromPrompt", (s) => s.prompts.from, (s, v) => { s.prompts.from = v; }),
  F("datePrompt", (s) => s.prompts.date, (s, v) => { s.prompts.date = v; }),
  F("labelsPrompt", (s) => s.prompts.labels, (s, v) => { s.prompts.labels = v; }),
];
const KEY = "settings.json";
const dig = (o: any, p: string[]) => p.reduce((x, k) => (x && typeof x === "object" ? x[k] : undefined), o);
const put = (o: any, p: string[], v: unknown) => { let x = o; for (const k of p.slice(0, -1)) { if (!x[k] || typeof x[k] !== "object") x[k] = {}; x = x[k]; } x[p[p.length - 1]] = v; };
const snap = (s: Settings) => Object.fromEntries(FIELDS.map((f) => [f.path.join("."), f.get(s)]));

/** Values as last pulled (after this app's clean-up): a field counts as changed here only if it differs from this. */
let base: Record<string, unknown> | null = null;
let applying = false;

/** Read settings.json (calls made while one is running share it, so startup reads it once). */
let pulling: Promise<boolean> | null = null;
export function pullShared(): Promise<boolean> {
  return (pulling ||= pullSharedNow().finally(() => { pulling = null; }));
}
async function pullSharedNow(): Promise<boolean> {
  const c = s3(); if (!c) return false;
  const cur = await c.getMaybe(c.prefix + KEY);
  if (!cur) return false;
  let raw: any; try { raw = JSON.parse(cur.text); } catch { return false; }
  // keep local edits that were not written yet
  const mine = snap(getSettings());
  const pendingLocal = base ? new Set(FIELDS.filter((f) => JSON.stringify(mine[f.path.join(".")]) !== JSON.stringify(base![f.path.join(".")])).map((f) => f.path.join("."))) : new Set<string>();
  applying = true;
  updateSettings((s) => {
    for (const f of FIELDS) {
      const v = dig(raw, f.path);
      if (v !== undefined && v !== null && !pendingLocal.has(f.path.join("."))) f.set(s, v);
    }
    return s;
  });
  applying = false;
  base = snap(getSettings()); // after clean-up: unknown remote values became our defaults, and are NOT changes
  for (const k of pendingLocal) base[k] = "\u0000"; // still to be written
  if (pendingLocal.size) void pushShared().catch(() => {});
  return true;
}

export async function pushShared(): Promise<void> {
  const c = s3(); if (!c || !base) return;
  const mine = snap(getSettings());
  const changed = FIELDS.filter((f) => JSON.stringify(mine[f.path.join(".")]) !== JSON.stringify(base![f.path.join(".")]));
  if (!changed.length) return;
  for (let i = 0; i < 5; i++) {
    const cur = await c.getMaybe(c.prefix + KEY, true, i > 0);
    let raw: any = {};
    try { raw = cur ? JSON.parse(cur.text) : {}; } catch { raw = {}; }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) raw = {};
    if (!raw.v) raw.v = 2;
    for (const f of changed) put(raw, f.path, mine[f.path.join(".")]);
    if (await c.putIf(c.prefix + KEY, JSON.stringify(raw), "application/json; charset=utf-8", cur?.etag || "")) {
      for (const f of changed) base[f.path.join(".")] = mine[f.path.join(".")];
      return;
    }
  }
}

/** Write shared-setting changes made on this device (debounced). */
let t: ReturnType<typeof setTimeout> | undefined;
export function watchShared() {
  return onSettings(() => {
    if (applying) return;
    clearTimeout(t);
    t = setTimeout(() => void pushShared().catch(() => {}), 1500);
  });
}
