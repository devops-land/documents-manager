/* A bottom sheet / dialog with the same markup as the original app (.lsheet → .lsheet-card → .lsheet-head). */
import type { ReactNode } from "react";

export function Sheet({ title, onClose, right, children, wide }: { title: string; onClose: () => void; right?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="lsheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className={"lsheet-card" + (wide ? " s-card" : "")}>
        <div className="lsheet-head"><h2>{title}</h2>{right}<button type="button" className="link-btn strong" onClick={onClose}>Done</button></div>
        <div className={"lsheet-body" + (wide ? " s-body" : "")}>{children}</div>
      </div>
    </div>
  );
}
