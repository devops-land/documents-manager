/* List thumbnail: loads when the row comes near the screen. */
import { useEffect, useRef, useState } from "react";
import { thumbUrl, thumbUrlNow } from "../lib/files";
import type { DocMeta } from "../lib/types";
import { isPdfDoc } from "../ui";

export function DocThumbnail({ d }: { d: DocMeta }) {
  const [src, setSrc] = useState<string | null>(() => thumbUrlNow(d.id));
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (src || !el.current) return;
    let stop = false;
    const o = new IntersectionObserver((es) => {
      if (!es[0].isIntersecting) return;
      o.disconnect();
      void thumbUrl(d).then((u) => { if (!stop && u) setSrc(u); });
    }, { rootMargin: "300px" });
    o.observe(el.current);
    return () => { stop = true; o.disconnect(); };
  }, [d.id, d.thumb, src]);
  const n = d.pageCount || d.files.filter((f) => f.kind === "image").length;
  return (
    <span className="att" ref={el}>
      {src ? <img loading="lazy" decoding="async" src={src} alt="" /> : <span className="ph">{isPdfDoc(d) ? "📄" : "🖼️"}</span>}
      {n > 1 && <span className="pg">{n}</span>}
    </span>
  );
}
