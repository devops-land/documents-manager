# Storage format

The bucket layout is plain JSON + files, so other tools (including the original server-based version of this app) can read and write the same bucket. All keys are relative to the optional Folder (prefix).

| Key | What |
| --- | --- |
| `meta/<id>.json` | One document's metadata (below). `<id>` matches `^[a-z0-9][a-z0-9-]{0,120}$`. |
| `files/<id>/original.pdf` | The PDF, for PDF documents. |
| `files/<id>/page-N.webp` | Page images (N from 1) for scanned documents. This app writes WebP when the browser can, else `page-N.jpg`. |
| `files/<id>/thumb.webp`, `files/<id>/raw-N.*` | Optional thumbnail / original photos written by other tools; kept, not used. |
| `state/user.json` | Shared per-user state: `{v, trash: {<id>: {at, labels}}, purged: {…}, read, pinned, archived, updatedAt}`. |
| `config/labels.json` | Label registry: `{v: 1, labels: {<name>: <emoji>}, updatedAt}`. |
| `index/search-embeddings.bin` | Search index (DMV1) for **Granite Embedding 311M Multilingual R2**: `"DMV1"`, u32 header length, header JSON `{model, dim, quant: "int8", ids, updatedAt}` padded to 4 bytes, a Float32 scale per row, then Int8 × dim per row (rows L2-normalised, v ≈ q × scale). `model` is `granite-embedding-311m-multilingual-r2-q8`, `dim` is `768`. |
| `settings.json` | Shared settings: `{v: 2, ocr: {phone, laptop}, ocrPages, metaModels: {title, from, date, labels}, metaPages, searchModel, titlePrompt, fromPrompt, datePrompt, labelsPrompt, …}`. |

`meta/<id>.json` fields used by this app (all other fields are **kept unchanged** when it saves):

```json
{
  "id": "m1abc2d-x7k3",
  "title": "Electricity bill March",
  "sender": "City Power",
  "date": "2026-03-01",
  "dateLabel": "Invoice date",
  "labels": ["Bills"],
  "labelEmojis": {"Bills": "💶"},
  "category": "Bills",
  "tags": [],
  "ocrPages": ["page 1 text", "page 2 text"],
  "ocrEngine": "ppocr-v6",
  "ocrPrev": {"at": "…", "ocrPages": ["…"]},
  "files": {"pdf": "files/<id>/original.pdf"},
  "pageCount": 2,
  "createdAt": "2026-03-02T10:00:00.000Z",
  "updatedAt": "2026-03-02T10:05:00.000Z"
}
```

`files` has `pdf` (PDF documents), `pages` (page images, also for PDFs when they exist) and `thumb` (optional).
This app uploads a `thumb.webp` for documents it creates. An older `ocr` string is read as
one page. Times are ISO 8601.

## Compatibility rules

Rules this app follows so it can share a bucket with other tools:

- It only writes `meta/<id>.json`, new files under `files/<id>/`, `config/labels.json` → `labels` (adds only) and
  `state/user.json` → `pinned`, `archived`, `read`, `readUpTo`, `trash` (read-modify-write with `If-Match`, so
  changes from other devices are merged, not lost).
- The list index, when the bucket has one (`index/manifest.json`, built by the original server's indexer):

  | Key | What |
  |---|---|
  | `index/manifest.json` | `{version, count, list: [{year, key, count}], preview: {year: key}, uploadIds: {uploadId: id}, overridesBaked: {id: at}, labels, fts, vocab, …}` (read only) |
  | `index/list/….json` | `{rows: [[n, id, date, title, titleDe, sender, labels[], pageCount, needsReview], …]}` (read only) |
  | `index/preview/….json` | `{p: {id: "one-line preview"}}` (read only) |
  | `index/fresh.json` | `{v: 1, docs: {id: {n, row, preview, at, uploadId, s: [words]}}, t: {token: [n…]}, hw}` — documents filed since the last index build. A new document gets the next number `n` (never reused, `hw` = highest) and `meta.uploadId`; the entry is dropped once `manifest.uploadIds[uploadId]` maps to it. |
  | `index/overrides.json` | `{v: 1, dates: {id: {row, orig, preview, at, date, title, titleDe, sender, labels}}}` — edits since the last index build (`row` = the list row as it is now, `orig` = labels as in the shards); ignored once `manifest.overridesBaked[id] >= at`. |

  The list = shard rows + `fresh.json` rows + active override rows, the same merge the original server does. Both
  JSON files are written read-modify-write with `If-Match`, so both apps see new documents and edits at once.
  The shards and keyword files (`fts`, `vocab`) are never written here.
- Optional model mirror (read only): `models/llm/<model_id>/resolve/main/…` (`mlc-chat-config.json`,
  `tensor-cache.json` or `ndarray-cache.json`, `tokenizer.json`, `params_shard_N.bin`) and `models/llm/libs/<lib>.wasm`.
  When the bucket has a metadata model there, it is downloaded from the bucket (4 files at a time, 1 on phones) into
  WebLLM's Cache Storage (`webllm/model`, `webllm/config`, `webllm/wasm`); otherwise from Hugging Face.
- `settings.json` is read on unlock and on every Refresh, so all devices use the same OCR engines, models, prompts and
  page limits. Only the fields you change in Settings are written back (with `If-Match`); every other field, and
  values this app does not know, stay as they are. S3 endpoint, bucket and keys stay on the device.
- It never deletes or renames objects. Delete adds the document to `state/user.json` → `trash`; whatever
  manages the bucket may purge it later. Documents in `trash` or `purged` are hidden here.
- Unknown fields in `meta/<id>.json` (summaries, translations, notes, …) are preserved on save. If the OCR text
  changes, the previous text is saved in `ocrPrev`.
- Search is by meaning only: `index/search-embeddings.bin` is downloaded when its ETag changes, documents embedded here are
  added to it when they are saved (`If-Match`), and Settings → Search → Rebuild search index writes a new one. The passage text
  per document is the original app's (title, original title, sender, labels, date, date label, summary, ≤ 1,800
  characters of the first pages), so vectors from both apps match. Rebuilding reads each `meta/<id>.json` (a few ahead).
