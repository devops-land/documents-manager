/* ✂️ Crop + straighten: drag the four corners onto the page, rotate in 90° steps if needed, done.
   Colours are never changed (see image/warp.ts). */
import { useEffect, useRef, useState } from "react";
import { Sheet } from "./Sheet";
import { cropStraighten, detectQuad, FULL, loadBitmap, type Quad } from "../image/warp";

export function CropEditor({ files, onDone, onCancel }: { files: File[]; onDone: (pages: Blob[]) => void; onCancel: () => void }) {
  const [i, setI] = useState(0);
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [url, setUrl] = useState("");
  const [quad, setQuad] = useState<Quad>(FULL);
  const [turns, setTurns] = useState(0);
  const [busy, setBusy] = useState(false);
  const done = useRef<Blob[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<number>(-1);

  useEffect(() => {
    let alive = true;
    const f = files[i];
    const u = URL.createObjectURL(f);
    setUrl(u);
    setTurns(0);
    loadBitmap(f).then((b) => {
      if (!alive) { b.close(); return; }
      setBmp(b);
      setQuad(detectQuad(b));
    });
    return () => { alive = false; URL.revokeObjectURL(u); };
  }, [files, i]);

  const move = (e: React.PointerEvent) => {
    if (drag.current < 0 || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    setQuad((q) => q.map((p, k) => (k === drag.current ? [x, y] : p)) as Quad);
  };

  const next = async (useAsIs: boolean) => {
    if (!bmp) return;
    setBusy(true);
    try {
      done.current.push(await cropStraighten(bmp, useAsIs ? FULL : quad, turns));
      bmp.close();
      setBmp(null);
      if (i + 1 < files.length) setI(i + 1);
      else onDone(done.current);
    } finally {
      setBusy(false);
    }
  };

  const pts = quad.map(([x, y]) => `${x * 100},${y * 100}`).join(" ");
  return (
    <Sheet title={`✂️ Crop page ${i + 1} of ${files.length}`} onClose={onCancel}>
      <p className="s-hint">Drag the corners onto the page edges. The photo is only cropped and straightened — colours stay exactly as they are.</p>
      <div className="crop" ref={box} onPointerMove={move} onPointerUp={() => (drag.current = -1)} onPointerLeave={() => (drag.current = -1)}>
        {url && <img src={url} alt="" draggable={false} />}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          <polygon points={pts} fill="rgba(37,99,235,.12)" stroke="#2563eb" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
        </svg>
        {quad.map(([x, y], k) => (
          <div key={k} className="handle" style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            onPointerDown={(e) => { drag.current = k; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); }} />
        ))}
      </div>
      <div className="dm-row" style={{ flexWrap: "wrap", justifyContent: "center", marginTop: 14 }}>
        <button className="btn ghost" onClick={() => setTurns((t) => (t + 3) % 4)}>↺ Rotate</button>
        <button className="btn ghost" onClick={() => setTurns((t) => (t + 1) % 4)}>↻ Rotate</button>
        {turns > 0 && <span className="pill">Turned {turns * 90}° when saved</span>}
        <button className="btn ghost" onClick={() => bmp && setQuad(detectQuad(bmp))}>🔍 Find page</button>
        <button className="btn ghost" onClick={() => setQuad(FULL)}>⬜ Whole photo</button>
      </div>
      <div className="dm-row" style={{ justifyContent: "center" }}>
        <button className="btn ghost" disabled={busy || !bmp} onClick={() => next(true)}>Use as is</button>
        <button className="btn" disabled={busy || !bmp} onClick={() => next(false)}>{busy ? "⏳ Saving…" : "✅ Done"}</button>
      </div>
    </Sheet>
  );
}
