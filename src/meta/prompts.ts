/* ✨ Metadata prompts and answer clean-up. The model sees only THIS document's text (never other documents),
   and fields stay empty when the model does not deliver ("🧾 Tap 🔄 to generate"). */
import type { Label, MetaField } from "../lib/types";
import { sanitizeField } from "../lib/privacy";

export type Msg = { role: "user"; content: string };

/** The raw text of the first N pages, spaces collapsed so more of page 1 fits, capped at `max` characters. */
export function rawText(pages: string[], max: number): string {
  return pages
    .slice(0, 200)
    .map((p) => String(p || "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n[\n ]*/g, "\n").trim())
    .filter(Boolean)
    .join("\n\n")
    .slice(0, max);
}

/** The first short lines of page 1 (its heading, e.g. "Payslip for May 2021"). */
export function headingLines(pages: string[]): string {
  const out: string[] = [];
  for (let l of String(pages[0] || "").split(/\n/)) {
    l = l.replace(/\s+/g, " ").trim();
    if (l.replace(/[^\p{L}]/gu, "").length < 4 || l.length > 80) continue;
    out.push(l);
    if (out.length >= 6) break;
  }
  return out.join(" | ").slice(0, 300);
}

/** When 🔄 generates again: ask for something different from the last answers. */
function withAvoid(prompt: string, avoid?: string[]): string {
  const seen: string[] = [];
  for (const v of avoid || []) {
    const t = String(v || "").replace(/\s+/g, " ").trim();
    if (!t) continue;
    const i = seen.findIndex((x) => x.toLowerCase() === t.toLowerCase());
    if (i >= 0) seen.splice(i, 1);
    seen.push(t);
  }
  const last = seen.slice(-5);
  return last.length ? prompt + "\nGive a different answer than: " + last.join("; ") : prompt;
}

export function messagesFor(field: MetaField, o: { prompt: string; pages: string[]; text: string; labels: Label[]; recipients: string[]; avoid?: string[] }): Msg[] {
  let ask = withAvoid(o.prompt, o.avoid);
  if (field === "title") {
    const head = headingLines(o.pages);
    return [{ role: "user", content: ask + (head ? "\n\nHeading of the document: " + head : "") + "\n\nDocument text:\n" + o.text }];
  }
  if (field === "labels") {
    const listed = o.labels.map((l) => (l.emoji ? l.emoji + " " : "") + l.name).join(", ");
    return [{ role: "user", content: ask + "\n\n" + listed + "\n\n" + o.text }];
  }
  if (field === "date") {
    const cands = dateCandidates(o.text);
    return [{
      role: "user",
      content: ask
        + (cands.length ? "\n\nDates found in the text (pick the document/issue date, not a birth date or deadline): " + cands.join(", ") : "")
        + "\n\nDocument text:\n" + o.text,
    }];
  }
  if (field === "from" && o.recipients.length) ask += " The recipient is " + o.recipients.join(" / ") + ": never answer with that name.";
  return [{ role: "user", content: ask + "\n\n" + o.text }];
}

/** Date needs headroom: Qwen3 may emit a short <think> block before the answer. */
export const maxTokensFor = (f: MetaField) => (f === "title" ? 48 : f === "date" ? 64 : 48);

/* ---------- answer clean-up */
/** Qwen3 / Qwen3.5 may emit a (possibly empty) <think>…</think> block first. */
const noThink = (out: string) => String(out || "").replace(/<think>[\s\S]*?(<\/think>|$)/gi, "").replace(/<\/?think>/gi, "");
const unwrap = (s: string) => {
  let t = String(s || "");
  t = t.replace(/^\*+\s*/, "").replace(/\s*\*+$/g, "").trim();
  t = t.replace(/^["'“”„«»`]+|["'“”«»`]+$/g, "").trim();
  return t.replace(/^\*+\s*/, "").replace(/\s*\*+$/g, "").trim();
};
function firstCleanLine(out: string, prefix?: RegExp): string {
  for (const line of noThink(out).split(/\n/).map((l) => l.trim()).filter(Boolean)) {
    let t = unwrap(line);
    if (prefix) t = t.replace(prefix, "").trim();
    t = unwrap(t);
    if (t) return t;
  }
  return "";
}

const FOLD: Record<string, string> = { "ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss" };
const norm = (s: string) => [...String(s || "").toLowerCase()].map((c) => FOLD[c] || c).join("").normalize("NFD").replace(/\p{M}/gu, "");
const words = (s: string) => norm(s).replace(/\(.*?\)/g, " ").match(/[a-z0-9]+/g) || [];

/** True when every real word of `s` belongs to one of the recipient names ("Jane Doe", "J. Doe", "Doe"). */
export function isRecipient(s: string, recipients: string[]): boolean {
  const ws = words(s).filter((w) => w.length >= 3);
  if (!ws.length) return false;
  return recipients.some((r) => {
    const own = new Set(words(r).filter((w) => w.length >= 3));
    return own.size > 0 && ws.every((w) => own.has(w));
  });
}

export function parseTitle(out: string): string {
  const t = firstCleanLine(out, /^(document\s+)?(title|titel)\s*[:：*\-]+\s*/i);
  return sanitizeField(t);
}

export function parseSender(out: string, recipients: string[]): string {
  let t = firstCleanLine(out, /^(from|sender|issued\s+by|issued|organisation|organization|absender|von|company|name)\s*[:：*\-]+\s*/i);
  if (!t || /^(unknown|n\/?a|none|not specified|not sure|-|–|—)$/i.test(t)) return "";
  t = sanitizeField(t);
  return t && !isRecipient(t, recipients) ? t : "";
}

const pad = (n: number) => String(n).padStart(2, "0");
function validIso(s: string): boolean {
  const d = new Date(s + "T00:00:00Z");
  if (isNaN(+d) || d.toISOString().slice(0, 10) !== s) return false;
  const max = new Date(); max.setUTCDate(max.getUTCDate() + 60);
  return s >= "1900-01-01" && d <= max;
}
function toIso(y: number, month: number, day: number): string {
  if (y < 100) y += y > 60 ? 1900 : 2000;
  const s = `${y}-${pad(month)}-${pad(day)}`;
  return validIso(s) ? s : "";
}

const MONTH_NUM: Record<string, number> = {
  jan: 1, january: 1, januar: 1,
  feb: 2, february: 2, februar: 2,
  mar: 3, march: 3, maerz: 3, märz: 3, marz: 3,
  apr: 4, april: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juni: 6,
  jul: 7, july: 7, juli: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, okt: 10, oktober: 10,
  nov: 11, november: 11,
  dec: 12, december: 12, dez: 12, dezember: 12,
};
const monthOf = (s: string) => MONTH_NUM[norm(s).replace(/\./g, "")] || 0;

const DATE_PREFIX = /^(document\s+date|issue\s+date|letter\s+date|dated|datum|ausstellungsdatum|date|answer)\s*[:：*\-]+\s*/i;
const DATE_NOISE = /^(unknown|n\/?a|none|undated|not sure|yyyy-mm-dd|dd\.?mm\.?yyyy|dd\/mm\/yyyy|mm\/dd\/yyyy|-|–|—)$/i;

/** Turn one candidate string into YYYY-MM-DD, or "" if it is not a usable date. */
function parseDateToken(raw: string): string {
  let t = unwrap(String(raw || "").replace(/[.,;]+$/g, "").trim());
  t = t.replace(DATE_PREFIX, "").trim();
  t = t.replace(/^(the\s+)?(document\s+)?date\s+(is|was|=)\s+/i, "").trim();
  t = unwrap(t.replace(/[.,;]+$/g, "").trim());
  if (!t || DATE_NOISE.test(t)) return "";

  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return toIso(+m[1], +m[2], +m[3]);

  m = t.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4}|\d{2})$/);
  if (m) return toIso(+m[3], +m[2], +m[1]);

  // Slashes: prefer day/month/year (European docs); fall back to month/day/year when needed.
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12) return toIso(y, b, a);
    if (b > 12) return toIso(y, a, b);
    return toIso(y, b, a) || toIso(y, a, b);
  }

  m = t.match(/^(\d{1,2})\s+([A-Za-zäöüÄÖÜß.]{3,})\s+(\d{4}|\d{2})$/);
  if (m) { const mo = monthOf(m[2]); if (mo) return toIso(+m[3], mo, +m[1]); }

  m = t.match(/^([A-Za-zäöüÄÖÜß.]{3,})\s+(\d{1,2}),?\s+(\d{4}|\d{2})$/);
  if (m) { const mo = monthOf(m[1]); if (mo) return toIso(+m[3], mo, +m[2]); }

  return "";
}

const DATE_FINDERS: RegExp[] = [
  /\b(\d{4}-\d{1,2}-\d{1,2})\b/g,
  /\b(\d{1,2}\.\s*\d{1,2}\.\s*\d{2,4})\b/g,
  /\b(\d{1,2}\/\d{1,2}\/\d{2,4})\b/g,
  /\b(\d{1,2}\s+[A-Za-zäöüÄÖÜß.]{3,}\s+\d{2,4})\b/gi,
  /\b([A-Za-zäöüÄÖÜß.]{3,}\s+\d{1,2},?\s+\d{2,4})\b/gi,
];

/**
 * YYYY-MM-DD (also accepts DD.MM.YYYY, slashes, month names, and dates buried in a short reply).
 * Small models often echo the format ("YYYY-MM-DD") or wrap the date in prose — scan past that.
 * "unknown" / invalid → "".
 */
export function parseDate(out: string): string {
  const fromLine = parseDateToken(firstCleanLine(out, DATE_PREFIX));
  if (fromLine) return fromLine;

  const cleaned = noThink(out);
  for (const re of DATE_FINDERS) {
    for (const m of cleaned.matchAll(re)) {
      const got = parseDateToken(m[1]);
      if (got) return got;
    }
  }
  return "";
}

const DOC_DATE_HINT = /(?:ausstellungsdatum|rechnungsdatum|belegdatum|document\s+date|issue\s+date|invoice\s+date|letter\s+date|dated|datum|date)\b/i;
const NOT_DOC_DATE_HINT = /(?:geburtsdatum|date of birth|geboren(?:\s+am)?|geb\.|dob|g(?:ü|u)ltig\s+bis|valid(?:ity)?\s+(?:until|thru|through)|f(?:ä|a)llig(?:keit)?|due\s+date|deadline|birth)\b/i;

type ScoredDate = { iso: string; score: number; at: number };

function scoreDateAt(text: string, at: number, iso: string): number {
  const before = text.slice(Math.max(0, at - 48), at);
  let score = 0;
  // letterheads / early pages beat footer deadlines
  if (at < 400) score += 4;
  else if (at < 1200) score += 2;
  if (DOC_DATE_HINT.test(before)) score += 8;
  if (NOT_DOC_DATE_HINT.test(before)) score -= 12;
  // prefer recent-ish document dates over ancient ones buried in IDs
  if (iso >= "1990-01-01") score += 1;
  if (iso >= "2010-01-01") score += 1;
  return score;
}

/** Every usable calendar date in OCR/LLM text, best document-date guesses first. */
export function dateCandidates(text: string, limit = 8): string[] {
  const raw = String(text || "");
  const best = new Map<string, ScoredDate>();
  for (const re of DATE_FINDERS) {
    for (const m of raw.matchAll(re)) {
      const iso = parseDateToken(m[1]);
      if (!iso) continue;
      const at = m.index ?? 0;
      const score = scoreDateAt(raw, at, iso);
      const prev = best.get(iso);
      if (!prev || score > prev.score || (score === prev.score && at < prev.at)) best.set(iso, { iso, score, at });
    }
  }
  return [...best.values()]
    .filter((d) => d.score >= 0)
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, limit)
    .map((d) => d.iso);
}

/** Best document/issue date from OCR text when the model does not deliver one. */
export function guessDateFromText(text: string): string {
  const cands = dateCandidates(text, 1);
  return cands[0] || "";
}

/** Only names from the label list; never invents new labels. At most 3. */
export function parseLabels(out: string, labels: Label[]): string[] {
  const canon = new Map(labels.map((l) => [l.name.toLowerCase(), l.name]));
  const raw = noThink(out).replace(/^(labels?|tags?)\s*[:：-]\s*/i, "");
  const got: string[] = [];
  for (let p of raw.split(/[,;\n•·|/]+/)) {
    p = p.replace(/^[\s*\-–—\d.)]+/, "").trim();
    p = p.replace(/^\*+|\*+$/g, "").replace(/^["'“”«»`]+|["'“”«»`]+$/g, "").trim();
    p = p.replace(/^\p{Extended_Pictographic}(?:\uFE0F)?\s*/u, "").trim();
    const name = canon.get(p.toLowerCase());
    if (name && !got.includes(name)) got.push(name);
    if (got.length >= 3) break;
  }
  return got;
}
