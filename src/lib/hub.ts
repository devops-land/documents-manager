/* 🧠 Model hub: keeps the memory rules in one place and tells the UI what is happening.

   Memory rules (learned the hard way on iPhone Safari / WKWebView):
   1. Only ONE model is in memory at a time. Before an engine loads, every other loaded engine is unloaded
      (OCR ↔ metadata ↔ search). Each engine registers an `unload()` here.
   2. Downloads run one file at a time and stream straight into the model cache (lib/modelcache.ts).
   3. While models are downloading, document processing waits ("⏸️ Waiting for models to finish downloading…").
   4. Engines unload when idle (30 s on phones, 3 min on desktops). */
import { useSyncExternalStore } from "react";
import { isPhone } from "./device";

export type EngineKind = "ocr" | "meta" | "search";

export interface EngineState {
  kind: EngineKind;
  key: string;
  name: string;
  state: "loading" | "ready";
}

interface Engine {
  kind: EngineKind;
  unload: () => Promise<void>;
}

export interface Activity {
  /** "⬇️ Downloading models… 42%" etc. Empty when idle. */
  banner: string;
  downloading: boolean;
  pct: number | null;
  loaded: EngineState[];
  queued: number;
  paused: boolean;
}

const engines = new Map<EngineKind, Engine>();
const loaded = new Map<EngineKind, EngineState>();
const downloads = new Map<string, { label: string; loaded: number; total: number }>();
let work = "";
let notice = "";
let queued = 0;
let snapshot: Activity = { banner: "", downloading: false, pct: null, loaded: [], queued: 0, paused: false };
const listeners = new Set<() => void>();

function rebuild() {
  let banner = "";
  let pct: number | null = null;
  if (downloads.size) {
    let l = 0, t = 0;
    for (const d of downloads.values()) { l += d.loaded; t += d.total; }
    pct = t > 0 ? Math.min(99, Math.floor((l / t) * 100)) : null;
    banner = "⬇️ Downloading models…" + (pct != null ? " " + pct + "%" : "");
  } else {
    const loading = [...loaded.values()].find((e) => e.state === "loading");
    if (loading) banner = "🧠 Loading " + loading.name + " into memory…";
    else if (work) banner = work;
    else if (notice) banner = notice;
  }
  const paused = downloads.size > 0 && queued > 0;
  snapshot = { banner, downloading: downloads.size > 0, pct, loaded: [...loaded.values()], queued, paused };
  listeners.forEach((f) => f());
}

export const hub = {
  register(kind: EngineKind, unload: () => Promise<void>) {
    engines.set(kind, { kind, unload });
  },
  /** Call before loading an engine of `kind`: unloads every other kind first (rule 1). */
  async makeRoom(kind: EngineKind) {
    for (const [k, e] of engines) {
      if (k !== kind && loaded.has(k)) {
        try { await e.unload(); } catch { /* ignore */ }
        loaded.delete(k);
      }
    }
    // Give the GPU / WASM heap a moment to actually free memory on phones before the next big allocation.
    if (isPhone()) await new Promise((r) => setTimeout(r, 400));
    rebuild();
  },
  setLoaded(kind: EngineKind, key: string, name: string, state: EngineState["state"]) {
    loaded.set(kind, { kind, key, name, state });
    rebuild();
  },
  setUnloaded(kind: EngineKind) {
    loaded.delete(kind);
    rebuild();
  },
  downloadProgress(id: string, label: string, l: number, t: number) {
    downloads.set(id, { label, loaded: l, total: t });
    rebuild();
  },
  downloadDone(id: string) {
    downloads.delete(id);
    rebuild();
    if (!downloads.size) waiters.splice(0).forEach((f) => f());
  },
  /** Rule 3: resolves once no model is downloading. */
  waitForDownloads(): Promise<void> {
    if (!downloads.size) return Promise.resolve();
    return new Promise((r) => waiters.push(r));
  },
  setWork(text: string) {
    work = text;
    rebuild();
  },
  /** Lowest-priority banner line, e.g. "⚠️ Not enough storage…" from the startup model download. */
  setNotice(text: string) {
    notice = text;
    rebuild();
  },
  setQueued(n: number) {
    queued = n;
    rebuild();
  },
  idleMs: () => (isPhone() ? 30_000 : 180_000),
  get: () => snapshot,
};
const waiters: (() => void)[] = [];

export function useActivity(): Activity {
  return useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => snapshot);
}
