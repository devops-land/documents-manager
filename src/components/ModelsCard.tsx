/* 🧠 Models: every model in use, what it is for, whether it is in memory / on this device / downloading, its size. */
import { useEffect, useState } from "react";
import { LLM_BY_KEY, OCR_BY_KEY, SEARCH_BY_KEY } from "../lib/catalog";
import { useActivity } from "../lib/hub";
import { ocrEngineKey, useSettings } from "../lib/settings";
import { isPhone, probeGpu, type GpuInfo } from "../lib/device";
import { ocrCached } from "../ocr/ocr";
import { llmCached } from "../meta/llm";
import { MODEL_CACHE } from "../lib/modelcache";

interface Row { use: string; kind: "ocr" | "meta" | "search"; key: string; name: string; size: string; runs: string }

export function ModelsCard() {
  const s = useSettings();
  const act = useActivity();
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  const [onDevice, setOnDevice] = useState<Record<string, boolean>>({});
  const [usage, setUsage] = useState("");

  const ocr = OCR_BY_KEY[ocrEngineKey()];
  const rows: Row[] = [
    { use: "📝 OCR", kind: "ocr", key: ocr.key, name: ocr.emoji + " " + ocr.name, size: ocr.approx, runs: ocr.kind === "vl" ? (gpu?.f16 ? "✅" : "❌ needs WebGPU + shader-f16") : "✅" },
    ...(["title", "from", "date", "labels"] as const).map((f) => {
      const m = LLM_BY_KEY[s.metaModels[f]];
      const runs = !gpu ? "…"
        : isPhone() && m.desktopOnly ? "❌ too big for a phone"
        : m.phoneRisk && isPhone() ? "⚠️ may crash"
        : m.runtime === "transformers"
          ? (gpu.webgpu ? "✅" : "✅ WASM (slower)")
          : !gpu.webgpu ? "❌ no WebGPU" : "✅";
      return { use: { title: "📝 Title", from: "📨 From", date: "📅 Date", labels: "🏷️ Labels" }[f], kind: "meta" as const, key: m.key, name: m.emoji + " " + m.name, size: m.approx, runs };
    }),
    (() => { const m = SEARCH_BY_KEY[s.searchModel]; return { use: "🔍 Search", kind: "search" as const, key: m.key, name: m.emoji + " " + m.name, size: m.approx, runs: "✅" }; })(),
  ];

  useEffect(() => {
    void probeGpu().then(setGpu);
    (async () => {
      const o: Record<string, boolean> = {};
      o["ocr:" + ocr.key] = await ocrCached(ocr.key);
      for (const k of new Set(Object.values(s.metaModels))) o["meta:" + k] = await llmCached(k);
      const m = SEARCH_BY_KEY[s.searchModel];
      try { o["search:" + m.key] = !!(await (await caches.open("transformers-cache")).keys()).some((r) => r.url.includes(m.hf)); } catch { o["search:" + m.key] = false; }
      setOnDevice(o);
      if (navigator.storage?.estimate) {
        const e = await navigator.storage.estimate();
        setUsage(`💾 This app uses ${Math.round((e.usage || 0) / 1e6)} MB of ${Math.round((e.quota || 0) / 1e6)} MB available.`);
      }
    })();
  }, [s.metaModels, s.searchModel, ocr.key, act.downloading]);

  const state = (r: Row) => {
    const l = act.loaded.find((x) => x.kind === r.kind && x.key === r.key);
    if (l) return <span className={"state-" + l.state}>{l.state === "ready" ? "🟢 In memory" : "🟡 Loading…"}</span>;
    if (act.downloading && onDevice[r.kind + ":" + r.key] === false) return <span className="state-loading">⬇️ Downloading…</span>;
    return onDevice[r.kind + ":" + r.key] ? "💾 On this device" : "☁️ Not downloaded yet";
  };

  return (
    <div className="s-sec">
      <h3 className="s-h">🧠 Models</h3>
      {act.banner && <p className="s-hint">{act.banner}</p>}
      <table className="mtable"><tbody>
        {rows.map((r, i) => (
          <tr key={i}><td>{r.use}</td><td>{r.name}<div className="s-hint">{r.size} · runs here: {r.runs}</div></td><td>{state(r)}</td></tr>
        ))}
      </tbody></table>
      <p className="s-hint">Only one model is in memory at a time. The selected models download in the background when the app starts (and when you change one) and stay cached ({MODEL_CACHE}, WebLLM and transformers.js caches). {usage}</p>
    </div>
  );
}
