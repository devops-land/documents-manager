/* Small helpers shared by the list and the document view (same wording and formats as the original app). */
import type { ReactNode } from "react";
import { getSettings } from "./lib/settings";
import type { DocMeta } from "./lib/types";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const parseDate = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
export const iso = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
export function shortDate(s: string) {
  const d = parseDate(s); if (!d) return s || "";
  if (d.getFullYear() === new Date().getFullYear()) return d.getDate() + " " + MONTHS[d.getMonth()].slice(0, 3);
  return String(d.getDate()).padStart(2, "0") + "." + String(d.getMonth() + 1).padStart(2, "0") + "." + String(d.getFullYear()).slice(2);
}
export const longDate = (s: string) => { const d = parseDate(s); return d ? DAYS[d.getDay()] + ", " + d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear() : (s || ""); };
export const shortIso = (v: string) => { const x = new Date(v); return isNaN(+x) ? "" : x.getDate() + " " + MONTHS[x.getMonth()].slice(0, 3) + " " + x.getFullYear(); };

export function emojiOf(label: string, d?: DocMeta): string {
  return getSettings().labels.find((l) => l.name === label)?.emoji || (d?.legacy?.labelEmojis as Record<string, string> | undefined)?.[label] || "🏷️";
}
export const labelText = (l: string, d?: DocMeta) => emojiOf(l, d) + " " + l;

const FOLD: Record<string, string> = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };
const norm = (s: string) => [...String(s || "").toLowerCase()].map((c) => FOLD[c] || c).join("").normalize("NFD").replace(/\p{M}/gu, "");
export const termsOf = (q: string) => norm(q).split(/\s+/).filter((t) => t.length >= 2);
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Highlight search words with <mark> (simple, case-insensitive). */
export function hl(text: string, q: string): ReactNode {
  const t = String(text || "");
  const terms = q.trim().split(/\s+/).filter((x) => x.length >= 2);
  if (!terms.length || !t) return t;
  const re = new RegExp("(" + terms.map(reEsc).join("|") + ")", "giu");
  return t.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

export const summaryOf = (d: DocMeta) => {
  let t = String(d.legacy?.summary || "").replace(/\s+/g, " ").trim();
  if (t) t = t[0].toUpperCase() + t.slice(1);
  return t.length <= 170 ? t : t.slice(0, 170).replace(/\s+\S*$/, "") + "…";
};
export const isPdfDoc = (d: DocMeta) => d.files.some((f) => f.kind === "pdf");
export const pageImages = (d: DocMeta) => d.files.filter((f) => f.kind === "image");
