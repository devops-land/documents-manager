# 📁 Documents Manager

Scan, read and organise your paper documents — on your own device. Documents Manager is a small PWA (an installable
web app) with **no backend**: OCR and AI run in the browser, and documents are read from and saved
directly to **your own S3-compatible bucket** (AWS S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, …).

![Demo: unlock, list, open a document, meaning search](docs/images/demo.gif)

- 📷 Scan with the camera or upload photos / PDFs
- ✂️ Crop and straighten photos (colours are never changed — no whitening, no filters)
- 📝 On-device OCR: PP-OCRv6 tiny (default) or medium, or PaddleOCR-VL on desktops with WebGPU
- 🧾 Title, sender (From), date and labels written by small on-device language models (WebLLM), one model per field
- 🔍 Search by meaning (EmbeddingGemma 300M)
- 🏷️ Your own labels (categories) — the model only picks from your list
- ☁️ Direct S3 storage (nothing kept on the device); keys encrypted with your password
- 🔒 Private numbers (IBAN, ID numbers, card numbers, birth dates…) stay in the full text only, never in titles or previews

<p align="center">
  <img src="docs/images/02-list.png" alt="Document list" width="48%" />
  <img src="docs/images/03-document.png" alt="Open document" width="48%" />
</p>
<p align="center">
  <img src="docs/images/01-unlock.png" alt="Unlock screen" width="48%" />
  <img src="docs/images/04-search.png" alt="Meaning search" width="48%" />
</p>

## How it works

```mermaid
flowchart LR
  subgraph Device["📱 / 💻 Your browser (PWA)"]
    UI[React UI] --> Q[Processing queue]
    Q --> OCR["📝 OCR<br/>onnxruntime-web (PP-OCRv6)<br/>or PaddleOCR-VL (WebGPU)"]
    Q --> LLM["🧾 Metadata<br/>WebLLM (Qwen, Llama, Gemma)"]
    Q --> EMB["🔍 Embeddings<br/>transformers.js"]
    UI --> IDB[("💾 IndexedDB<br/>settings + encrypted S3 keys only")]
    UI --> ST["☁️ Storage (SigV4 in the browser)"]
    Q --> ST
  end
  ST <-->|"HTTPS + CORS"| S3[("☁️ Your S3-compatible bucket<br/>meta/&lt;id&gt;.json + files/&lt;id&gt;/…")]
  OCR -. first use .-> HF["🤗 Model downloads<br/>(cached on the device)"]
  LLM -. first use .-> HF
  EMB -. first use .-> HF
```

Only one model is in memory at a time, model downloads go one file at a time straight into the cache, and new
documents wait ("⏸️ Waiting for models to finish downloading…") until the models are ready — this keeps phones from
running out of memory. See [docs/architecture.md](docs/architecture.md) and
[ADR 0001](docs/adr/0001-browser-only-pwa-with-direct-s3-storage.md).

## Run it

Requires Node.js 20+.

```bash
npm install
npm run models:fetch   # PP-OCRv6 tiny → public/models/ (also runs before build)
npm run dev            # http://localhost:5173
npm run build          # static files in dist/ (includes bundled OCR)
npm run preview        # serve dist/ locally
```

Host `dist/` on any static host with HTTPS (needed for the camera, WebGPU, service worker and crypto). Open it on your
phone and use **Share → Add to Home Screen** (iOS) or **Install app** (Chrome/Edge) to install it.

The metadata models need **WebGPU** (recent Chrome / Edge, Safari 26 / iOS 26). OCR and search work without it.

### Bundled models

**PP-OCRv6 tiny** (~12 MB, Apache-2.0) ships with the build under `/models/ppocr-v6t/` so the default OCR engine works
without a Hugging Face download. Run `npm run models:fetch` once (or rely on `prebuild`). Larger models (metadata LLMs,
search embeddings, PaddleOCR-VL) still download on first use and stay cached on the device.

### Tests

```bash
npm run test:unit      # Vitest
npm run test:e2e       # Playwright + in-memory fake S3 (builds + previews the app)
```

## Set up storage

1. Create a bucket (e.g. `documents`) at your S3-compatible provider.
2. Create an access key **scoped to that one bucket** with object read + write (and list). Don't use an
   account-wide or admin key: the key lives in your browser.
   - Cloudflare R2: *R2 → Manage API tokens → Create token → Object Read & Write → apply to specific bucket only*.
   - AWS: an IAM user with a policy allowing `s3:ListBucket`, `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on that bucket only.
3. Add a **CORS rule** to the bucket so the browser may talk to it (replace the origin with where you host the app;
   add `http://localhost:5173` for development):

   ```json
   [
     {
       "AllowedOrigins": ["https://docs.example.com", "http://localhost:5173"],
       "AllowedMethods": ["GET", "PUT", "DELETE", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   On R2 paste this under *Bucket → Settings → CORS policy*; on AWS under *Permissions → CORS*.
4. In the app: **⚙️ → ☁️ Storage**, fill in:

   | Field | AWS S3 | Cloudflare R2 | MinIO |
   |---|---|---|---|
   | Endpoint | `https://s3.<region>.amazonaws.com` | `https://<account-id>.r2.cloudflarestorage.com` | `https://minio.example.com` |
   | Region | e.g. `eu-central-1` | `auto` | `us-east-1` |
   | Path-style URLs | off (or on) | on | on |

   Then enter the access key ID, secret key and a password, tap **💾 Save keys** and **✅ Test**.

### Keys and the lock screen

The keys are encrypted with your password (PBKDF2-SHA-256, 600,000 rounds → AES-256-GCM) and stored only in this
browser's IndexedDB. The app asks for the password every time it opens and locks again after 15 minutes without use.
There is no password recovery: if you forget it, remove the keys and enter them again — your documents in the bucket are not affected.

### No local copies

The app works **directly on the bucket**, like the original server version — there is no sync and no offline mode.
On unlock and on **🔄 Refresh** it reads the list index — `index/manifest.json` with its per-year list and preview
shards, `index/fresh.json` and `index/overrides.json` (see Storage format) — plus `state/user.json`,
`config/labels.json`, `settings.json` and `index/search-embeddings.bin`. A document's full `meta/<id>.json` (text, summary,
files) is read only when you open it, and kept in memory for the session. A bucket without `index/manifest.json`
(e.g. a brand-new one) is read from `meta/<id>.json` instead (12 at a time). Thumbnails (`files/<id>/thumb.webp`, else the first page made small) and a document's pages and PDF
are fetched when shown and kept in memory only (object URLs, freed when the view closes / the tab closes).

Every change is written straight to the bucket: a new document's files, `meta/<id>.json` and its list row in
`index/fresh.json` once it has been read; edits to `meta/<id>.json` and `index/overrides.json` a moment after you type; ⭐ 🗄️ 🆕 🗑️ to `state/user.json`, labels to `config/labels.json`, settings to
`settings.json`. Nothing is ever deleted from the bucket: deleting a document moves it to the shared Trash.

The only things stored in the browser are the app settings, the **encrypted** S3 keys, and the downloaded AI models.
Documents, files and thumbnails left by earlier versions (IndexedDB `docs`/`files`, Cache Storage `dm-files`) are
deleted on start.

## Storage format

The bucket layout is plain JSON + files, so other tools (including the original server-based version of this app)
can read and write the same bucket. All keys are relative to the optional 📂 Folder (prefix).

| Key | What |
| --- | --- |
| `meta/<id>.json` | One document's metadata (below). `<id>` matches `^[a-z0-9][a-z0-9-]{0,120}$`. |
| `files/<id>/original.pdf` | The PDF, for PDF documents. |
| `files/<id>/page-N.webp` | Page images (N from 1) for scanned documents. This app writes WebP when the browser can, else `page-N.jpg`. |
| `files/<id>/thumb.webp`, `files/<id>/raw-N.*` | Optional thumbnail / original photos written by other tools; kept, not used. |
| `state/user.json` | Shared per-user state: `{v, trash: {<id>: {at, labels}}, purged: {…}, read, pinned, archived, updatedAt}`. |
| `config/labels.json` | Label registry: `{v: 1, labels: {<name>: <emoji>}, updatedAt}`. |
| `index/search-embeddings.bin` | 🧠 Search index (DMV1): `"DMV1"`, u32 header length, header JSON `{model, dim, quant: "int8", ids, updatedAt}` padded to 4 bytes, a Float32 scale per row, then Int8 × dim per row (rows L2-normalised, v ≈ q × scale). `model` is `embeddinggemma-300m-q4` (768). |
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
- `settings.json` is read on unlock and on every 🔄 Refresh, so all devices use the same OCR engines, models, prompts and
  page limits. Only the fields you change in ⚙️ Settings are written back (with `If-Match`); every other field, and
  values this app does not know, stay as they are. S3 endpoint, bucket and keys stay on the device.
- It never deletes or renames objects. 🗑️ Delete adds the document to `state/user.json` → `trash`; whatever
  manages the bucket may purge it later. Documents in `trash` or `purged` are hidden here.
- Unknown fields in `meta/<id>.json` (summaries, translations, notes, …) are preserved on save. If the OCR text
  changes, the previous text is saved in `ocrPrev`.
- Search is by meaning only: `index/search-embeddings.bin` is downloaded when its ETag changes, documents embedded here are
  added to it when they are saved (`If-Match`), and ⚙️ → 🔍 Search → 🔁 Rebuild search index writes a new one. The passage text
  per document is the original app's (title, original title, sender, labels, date, date label, summary, ≤ 1,800
  characters of the first pages), so vectors from both apps match. Rebuilding reads each `meta/<id>.json` (a few ahead).

## Settings

On start the app downloads the selected OCR, search and metadata models in the background ("⬇️ Downloading
models…", tap it for ⚙️ → 🧠 Models), and again when you pick another model. Documents wait while it runs; phones
download one file at a time; models already on the device are not downloaded again.

**⚙️** (bottom-left on phones, bottom-right on desktops) has short sections:
🧠 Models (what is loaded / downloaded, sizes) · 📝 OCR (engine per device type, 📄 pages to read, 1–200) ·
🧾 Metadata (a model per field, prompts, 📄 pages for metadata, your names so 📨 From never returns the recipient) ·
🔍 Search · ☁️ Storage · 🏷️ Labels · 🐞 Advanced (model download addresses).

## Models and licenses

Models are **not** included in this repository. They download on first use from Hugging Face / the official MLC
builds (configurable in 🐞 Advanced) and stay cached on the device. Check each model's license before using it:

| Model | Used for | Size | License |
|---|---|---|---|
| PP-OCRv6 tiny / medium | OCR | ≈ 12 MB (bundled) / 107 MB | Apache-2.0 |
| PaddleOCR-VL 1.6 (WebGPU build) | OCR, desktop only | ≈ 1.9 GB | Apache-2.0 |
| Qwen2.5 0.5B / 1.5B, Qwen3.5 0.8B | metadata | ≈ 0.3–0.9 GB (1.5B bundled) | Apache-2.0 |
| EmbeddingGemma 300M | search | ≈ 170 MB (bundled) | Gemma Terms of Use |

See [NOTICE](NOTICE) for the libraries and vendored code.

## Project layout

```
src/
  App.tsx                 boot (settings + vault) and unlock gate
  app/MainScreen.tsx      sidebar, list, search, 📷 Scan, ⚙️
  live.css                the original app's stylesheet (same look); styles.css = small additions
  components/             DocDetail, CropEditor, SettingsSheet, ModelsCard, Unlock, DocThumbnail, Sheet
  lib/                    settings, S3 client, vault, store, privacy, model hub, …
  image/                  page detection + crop/straighten (no colour changes)
  ocr/                    OCR dispatcher + PP-OCRv6 worker (bundled tiny weights from /models/)
  meta/                   WebLLM metadata extraction, prompts, answer clean-up
  search/                 embeddings worker + search
public/
  models/                 bundled PP-OCRv6 tiny (fetched; not in git) — see public/models/README.md
  sw.js                   service worker (app shell + model cache)
  vendor/paddleocr-vl/    PaddleOCR-VL WebGPU runtime (Apache-2.0)
e2e/                      Playwright end-to-end tests (fake S3)
tests/unit/               Vitest unit tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and PR checks. Security reports: [SECURITY.md](SECURITY.md).

## Known limitations

- Untested on real devices in this first release — please open issues.
- Edits and new documents are in `index/fresh.json` / `index/overrides.json` until the indexer rebuilds the shards; the original server's keyword search uses only the words of new documents, not of edited text.
- Everything needs the bucket (unlocked keys and a connection); there is no offline mode.
- A document is uploaded once it has been read: closing the tab while it is still being read loses it.
- 🗑️ Trash: documents can be restored; "Delete forever" is left to whatever manages the bucket (nothing is deleted here).
- Big documents are held in memory and uploaded with a single PUT (no multipart upload).
- Search uses EmbeddingGemma only; rebuild the index after upgrading from an older app that used another embedding model.
- No Arabic OCR with PP-OCRv6 (use PaddleOCR-VL on a desktop) and no automatic page rotation.

## License

[Apache License 2.0](LICENSE).
