/* ⚙️ Settings: one object in IndexedDB, auto-saved on every change. Never credentials: the S3 keys are kept
   separately, encrypted with the user's password (lib/vault.ts). */
import { useSyncExternalStore } from "react";
import { DEFAULT_LLM, DEFAULT_OCR, DEFAULT_SEARCH, LLM_BY_KEY, OCR_BY_KEY, SAFE_LLM, SEARCH_BY_KEY, type OcrKey } from "./catalog";
import { loadSettingsFile, saveSettingsFile } from "./db";
import type { Label, MetaField } from "./types";
import { deviceClass, isPhone } from "./device";

export const PAGES_MIN = 1;
export const PAGES_MAX = 200;
export const OCR_PAGES_DEFAULT = 5;
export const META_PAGES_DEFAULT = 5;

export const DEFAULT_PROMPTS: Record<MetaField, string> = {
  title:
    "What is this document? Use only the document text below. Reply with a short English title only (2–6 words): who issued it, what kind of document it is (as its own heading says) and, if it covers a period, the month and year. No quotes or labels.",
  from: "Who sent or issued this document? Reply with the organisation or person name only, nothing else. Never answer with the recipient.",
  date: 'What is the date of this document (issue or letter date, not birth dates or deadlines)? Reply with only the date like 2024-03-15, or unknown. Do not repeat the format.',
  labels:
    "Pick the labels that describe what this document IS, not words it mentions.\nChoose 1 to 3 labels, only from the list. If unsure, choose fewer.\nReply with the label names only, comma-separated, nothing else.\nExamples:\n- Payslip from employer → Work, Finance\n- Bank account statement → Bank statement, Finance\n- Residence permit card → Identity, Authority\n- Health insurance letter → Health, Insurance",
};

export const DEFAULT_LABELS: Label[] = [
  { name: "Finance", emoji: "💶" },
  { name: "Bank statement", emoji: "🏦" },
  { name: "Work", emoji: "💼" },
  { name: "Tax", emoji: "🧾" },
  { name: "Health", emoji: "🩺" },
  { name: "Insurance", emoji: "🛡️" },
  { name: "Identity", emoji: "🪪" },
  { name: "Authority", emoji: "🏛️" },
  { name: "Housing", emoji: "🏠" },
  { name: "Contract", emoji: "📝" },
  { name: "Education", emoji: "🎓" },
  { name: "Travel", emoji: "✈️" },
  { name: "Receipt", emoji: "🧾" },
  { name: "Car", emoji: "🚗" },
];

export interface Settings {
  /** OCR engine per device type (PaddleOCR-VL is desktop-only). */
  ocr: { phone: OcrKey; laptop: OcrKey };
  /** 📄 Pages to read with OCR (also limits 🔁 Run OCR again and the search text). */
  ocrPages: number;
  /** 🧾 One model per metadata field, the same on every device. */
  metaModels: Record<MetaField, string>;
  /** 📄 Pages for metadata (never more than ocrPages). */
  metaPages: number;
  /** Custom prompts; "" = the default prompt. */
  prompts: Record<MetaField, string>;
  labels: Label[];
  /** Names of the people the documents are addressed TO, so 📨 From never returns the recipient. Comma-separated. */
  recipientNames: string;
  searchModel: string;
  s3: { endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean };
  /** Where models download from. Defaults are the official sources; point them at your own mirror if you like. */
  sources: { huggingFace: string; webllmLibs: string };
  /** Free-form debug switches. */
  debug: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  ocr: { phone: DEFAULT_OCR, laptop: DEFAULT_OCR },
  ocrPages: OCR_PAGES_DEFAULT,
  metaModels: { title: DEFAULT_LLM, from: DEFAULT_LLM, date: DEFAULT_LLM, labels: DEFAULT_LLM },
  metaPages: META_PAGES_DEFAULT,
  prompts: { title: "", from: "", date: "", labels: "" },
  labels: DEFAULT_LABELS,
  recipientNames: "",
  searchModel: DEFAULT_SEARCH,
  s3: { endpoint: "", region: "auto", bucket: "", prefix: "", pathStyle: true },
  sources: {
    huggingFace: "https://huggingface.co",
    webllmLibs: "https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/v0_2_87/base",
  },
  debug: false,
};

const clamp = (n: unknown, lo: number, hi: number, def: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
};

export function normalize(raw: unknown): Settings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Partial<Settings>;
  const d = DEFAULT_SETTINGS;
  const okOcr = (k: unknown, phone: boolean): OcrKey =>
    typeof k === "string" && k in OCR_BY_KEY && !(phone && OCR_BY_KEY[k as OcrKey].laptopOnly) ? (k as OcrKey) : DEFAULT_OCR;
  const okLlm = (k: unknown) => (typeof k === "string" && k in LLM_BY_KEY ? k : DEFAULT_LLM);
  const mm = (o.metaModels || {}) as Partial<Record<MetaField, string>>;
  const title = okLlm(mm.title);
  const ocrPages = clamp(o.ocrPages, PAGES_MIN, PAGES_MAX, d.ocrPages);
  return {
    ocr: { phone: okOcr(o.ocr?.phone, true), laptop: okOcr(o.ocr?.laptop, false) },
    ocrPages,
    metaModels: { title, from: mm.from ? okLlm(mm.from) : title, date: okLlm(mm.date), labels: okLlm(mm.labels) },
    metaPages: Math.min(ocrPages, clamp(o.metaPages, PAGES_MIN, PAGES_MAX, d.metaPages)),
    prompts: { ...d.prompts, ...(o.prompts || {}) },
    labels: Array.isArray(o.labels) && o.labels.length ? o.labels.filter((l) => l && l.name) : d.labels,
    recipientNames: typeof o.recipientNames === "string" ? o.recipientNames : "",
    searchModel: typeof o.searchModel === "string" && o.searchModel in SEARCH_BY_KEY ? o.searchModel : d.searchModel,
    s3: (({ autoSync: _a, intervalMin: _i, ...r }) => ({ ...d.s3, ...r }))((o.s3 || {}) as any),
    sources: { ...d.sources, ...(o.sources || {}) },
    debug: !!o.debug,
  };
}

/* ---------- tiny store */
let cur: Settings = DEFAULT_SETTINGS;
let savedAt = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export async function initSettings(): Promise<Settings> {
  cur = normalize(await loadSettingsFile());
  recoverAfterCrash();
  emit();
  return cur;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function updateSettings(patch: (s: Settings) => Settings | Partial<Settings>) {
  const next = patch(structuredClone(cur));
  cur = normalize({ ...cur, ...next });
  emit();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await saveSettingsFile(cur);
    savedAt = Date.now();
    emit();
  }, 300);
}

export const getSettings = () => cur;
/** Plain subscription (outside React). */
export const onSettings = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const lastSavedAt = () => savedAt;

export function useSettings(): Settings {
  return useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => cur);
}
export function useSavedAt(): number {
  return useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => savedAt);
}

export const ocrEngineKey = (): OcrKey => (deviceClass() === "phone" ? cur.ocr.phone : cur.ocr.laptop);
export const promptFor = (f: MetaField) => cur.prompts[f].trim() || DEFAULT_PROMPTS[f];

/** Characters of document text the metadata models get: ≈ 300 per page, capped to fit a 2,048-token window
    (1,024 on phones). */
export function metaCharBudget(): number {
  const cap = isPhone() ? 1500 : 3400;
  return Math.min(cap, Math.max(300, cur.metaPages * 300));
}

/* ---------- crash recovery: if the app died while a metadata model was generating, use the safe model next time */
const CRASH_KEY = "dm.generating";
export let crashNotice = "";
export function setGenerating(on: boolean, model = "") {
  try {
    if (on) localStorage.setItem(CRASH_KEY, JSON.stringify({ model, at: Date.now() }));
    else localStorage.removeItem(CRASH_KEY);
  } catch { /* ignore */ }
}
function recoverAfterCrash() {
  let rec: { model?: string } | null = null;
  try { rec = JSON.parse(localStorage.getItem(CRASH_KEY) || "null"); } catch { rec = null; }
  if (!rec) return;
  localStorage.removeItem(CRASH_KEY);
  if (Object.values(cur.metaModels).every((k) => k === SAFE_LLM)) return;
  cur = normalize({ ...cur, metaModels: { title: SAFE_LLM, from: SAFE_LLM, date: SAFE_LLM, labels: SAFE_LLM } });
  crashNotice = `⚠️ The app closed while ${LLM_BY_KEY[rec.model || ""]?.name || "a metadata model"} was running, so all metadata fields now use ${LLM_BY_KEY[SAFE_LLM].name}. You can change this in ⚙️ Settings → 🧾 Metadata.`;
  void saveSettingsFile(cur);
}
