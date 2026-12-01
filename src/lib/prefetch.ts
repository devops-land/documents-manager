/* ⬇️ Startup sync (non-blocking): pull the search index from the bucket and download/warm the selected OCR,
   search and metadata models in the background. Progress shows in the "⬇️ Downloading models…" banner
   (tap → ⚙️ → 🧠 Models). Document processing still waits for downloads (lib/hub.ts); the list UI does not.
   Files already on the device are only looked up. Phones download one file at a time. Offline: waits for the
   connection. Storage full: says so and skips that model. */
import { hub } from "./hub";
import { getSettings, ocrEngineKey } from "./settings";
import { LLM_BY_KEY, OCR_BY_KEY, SEARCH_BY_KEY } from "./catalog";
import { storageConfigured } from "./files";
import { ocrCached, prefetchOcr } from "../ocr/ocr";
import { llmCached, prefetchLlm } from "../meta/llm";
import { prefetchSearch, unloadSearch } from "../search/search";
import { loadVectors } from "../search/vectors";
import { currentKeys } from "./vault";

const withTimeout = <T,>(p: Promise<T>, ms: number, def: T) => Promise.race([p, new Promise<T>((r) => setTimeout(() => r(def), ms))]);
const isQuota = (e: unknown) => { const x = e as { name?: string; message?: string }; return x?.name === "QuotaExceededError" || /quota|not enough storage|space/i.test(String(x?.message || "")); };

async function searchCached(key: string): Promise<boolean> {
  const m = SEARCH_BY_KEY[key]; if (!m) return false;
  // Bundled search weights ship with the app; still run prefetch once to warm Cache Storage from /models/hf/.
  if (m.bundled && "caches" in self) {
    const keys = await withTimeout(caches.open("transformers-cache").then((c) => c.keys()), 8000, null);
    if (!keys) return false;
    if (keys.some((r) => r.url.includes(m.hf) && /\.onnx(_data)?$/.test(r.url))) return true;
    return false;
  }
  if (!("caches" in self)) return false;
  const keys = await withTimeout(caches.open("transformers-cache").then((c) => c.keys()), 8000, null);
  if (!keys) return true; // can't tell quickly (slow Cache Storage): don't download again
  return keys.some((r) => r.url.includes(m.hf) && /\.onnx(_data)?$/.test(r.url));
}
async function freeBytes(): Promise<number> {
  try { const e = await navigator.storage.estimate(); return e.quota ? e.quota - (e.usage || 0) : Infinity; } catch { return Infinity; }
}

let running = false;
let again = false;
let waitingOnline = false;

export async function startPrefetch() {
  if (running) { again = true; return; }
  running = true;
  try { do { again = false; await once(); } while (again); } finally { running = false; }
}

/** Fire-and-forget on unlock / settings change: search index + model files. Never awaited by the UI. */
export function startBackgroundSync() {
  if (storageConfigured() && currentKeys()) {
    void loadVectors().catch((e) => console.warn("search index sync:", e));
  }
  void startPrefetch();
}

async function once() {
  if (!navigator.onLine) {
    hub.setNotice("📴 Offline · models download when you're back online");
    if (!waitingOnline) { waitingOnline = true; addEventListener("online", () => { waitingOnline = false; void startPrefetch(); }, { once: true }); }
    return;
  }
  hub.setNotice("");
  const s = getSettings();
  const ocr = ocrEngineKey();
  const steps: { name: string; bytes: number; cached: () => Promise<boolean>; run: () => Promise<void> }[] = [
    { name: OCR_BY_KEY[ocr].name, bytes: Number((OCR_BY_KEY[ocr] as { bytes?: number }).bytes) || 0, cached: () => ocrCached(ocr), run: () => prefetchOcr(ocr) },
    { name: SEARCH_BY_KEY[s.searchModel]?.name || "search model", bytes: SEARCH_BY_KEY[s.searchModel]?.bytes || 0, cached: () => searchCached(s.searchModel), run: async () => { await prefetchSearch(); await unloadSearch(); } },
    ...[...new Set(Object.values(s.metaModels))].filter((k) => LLM_BY_KEY[k]).map((k) => ({ name: LLM_BY_KEY[k].name, bytes: LLM_BY_KEY[k].bytes || 0, cached: () => llmCached(k), run: () => prefetchLlm(k) })),
  ];
  const problems: string[] = [];
  for (const st of steps) {
    try {
      if (await withTimeout(st.cached(), 8000, true)) continue;
      const free = await freeBytes();
      if (st.bytes && free < st.bytes * 1.1) { problems.push(`⚠️ Not enough storage for ${st.name}: needs about ${Math.round(st.bytes / 1e6)} MB, ${Math.round(free / 1e6)} MB free`); continue; }
      await st.run();
    } catch (e) {
      if (!navigator.onLine) { again = false; return once(); }
      problems.push(isQuota(e) ? `⚠️ Not enough storage for ${st.name}` : `⚠️ ${st.name} did not download: ${String((e as Error)?.message || e).slice(0, 120)}`);
    }
  }
  hub.setNotice(problems.length ? problems[0] + (problems.length > 1 ? ` (+${problems.length - 1} more)` : "") + " · tap for ⚙️ Models" : "");
}
