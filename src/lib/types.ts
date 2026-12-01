export type MetaField = "title" | "from" | "date" | "labels";
export const META_FIELDS: MetaField[] = ["title", "from", "date", "labels"];

export interface DocFile {
  /** File name inside the document folder, e.g. `page-1.jpg` or `original.pdf`. */
  name: string;
  kind: "image" | "pdf";
  type: string;
  bytes: number;
  /** Bucket key when it is not `files/<id>/<name>` (e.g. a conflict copy pointing at the original's files). */
  key?: string;
}

export type DocStatus = "queued" | "reading" | "metadata" | "ready" | "error";

export interface DocMeta {
  id: string;
  createdAt: number;
  /** Milliseconds. Every change bumps it; written to the bucket as updatedAt. */
  updatedAt: number;
  deleted?: boolean;
  title: string;
  sender: string;
  /** YYYY-MM-DD or "" (no default date: empty until the model finds one). */
  date: string;
  labels: string[];
  files: DocFile[];
  pageCount?: number;
  /** Bucket key of a small thumbnail (files/<id>/thumb.webp), when there is one. */
  thumb?: string;
  /** Full OCR text per page. Private details (IBAN, ID numbers, …) may appear ONLY here. */
  ocrPages: string[];
  /** The text before the last 🔁 Run OCR again. */
  ocrPrev?: string[];
  ocrEngine?: string;
  status: DocStatus;
  error?: string;
  /** Which model produced each field ("" = typed by the user). */
  metaBy?: Partial<Record<MetaField, string>>;
  embedding?: { model: string; dim: number; b64: string };
  /** The document's stored JSON as last read from or written to the bucket (fields this app does not use are kept and written back unchanged). */
  legacy?: Record<string, unknown>;
  /** Only the list row is loaded (from the index); the full meta/<id>.json is read when the document is opened. */
  lite?: boolean;
}

export interface Label {
  name: string;
  emoji: string;
}
