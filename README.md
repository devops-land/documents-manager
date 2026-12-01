# 📁 Documents Manager

**Take a photo of a bill or letter — your browser reads it, names it, and finds it later by meaning.**  
No cloud AI API. No app server. The smart parts run **in the frontend** (your phone or laptop tab), and files live in **a bucket you own**.

![Demo: unlock, list, open a document, meaning search](docs/images/demo.gif)

## AI in the frontend (not in the cloud)

When you add a document, models download once (then stay cached) and run **locally in the page** — WebGPU / WebAssembly, not a remote “send my PDF to an API” service. Your scans are not uploaded to OpenAI, Google, or anyone else’s model endpoint.

| Step | What happens | Model (in the browser) |
| --- | --- | --- |
| 📝 **Read the page** | Turns the photo/PDF into text | **PP-OCRv6** (PaddleOCR) — tiny by default, or medium; on a strong desktop you can use **PaddleOCR-VL 1.6** for harder scripts |
| 🧾 **Fill in the filing card** | Suggests title, sender, date, and labels | Small **Qwen** chat models via **WebLLM** — pick **Qwen2.5 0.5B**, **Qwen3.5 0.8B**, or **Qwen2.5 1.5B** (default) per field |
| 🔍 **Search by meaning** | “utility power charge” finds the electricity bill | **IBM Granite Embedding 311M Multilingual R2** via **transformers.js** |

Only **one** of those engines sits in memory at a time (so phones don’t fall over). Downloads are one file at a time; while models are still fetching, new documents wait with a clear banner.

### Meet the models

**📝 Reading text — PaddleOCR**

- **PP-OCRv6 tiny** (~12 MB) — default, ships with the app. Fast on phones; many Latin-script languages (incl. English & German).
- **PP-OCRv6 medium** (~107 MB) — same family, more accurate, still classical OCR.
- **PaddleOCR-VL 1.6** (~1.9 GB, desktop + WebGPU) — vision-language OCR for 100+ languages (incl. Arabic). Big download; falls back to tiny if it can’t run.

**🧾 Understanding the document — Qwen (WebLLM)**

These are real instruct LLMs, quantized, running in-tab:

- **Qwen2.5 0.5B** (~295 MB) — lightest; good “safe” choice on phones.
- **Qwen3.5 0.8B** (~454 MB) — newer small multilingual Qwen.
- **Qwen2.5 1.5B** (~887 MB) — default everyday model; can ship with the build.

You can assign a **different model per field** (title / from / date / labels). Labels only come from **your** list — the model doesn’t invent random categories.

**🔍 Meaning search — IBM Granite Embedding**

- **[Granite Embedding 311M Multilingual R2](https://huggingface.co/ibm-granite/granite-embedding-311m-multilingual-r2)** (~298 MB q8 ONNX, **Apache-2.0**) — IBM’s multilingual embedding model (768-d). Search is by *meaning*, not exact keywords. The browser build uses the ONNX port [`onnx-community/granite-embedding-311m-multilingual-r2-ONNX`](https://huggingface.co/onnx-community/granite-embedding-311m-multilingual-r2-ONNX) (bundled under `/models/hf/` after `npm run models:fetch`).

Full license table: [Models and licenses](#models-and-licenses). Deeper internals: [docs/architecture.md](docs/architecture.md).

## Privacy in plain words

- **Documents stay in your S3-compatible bucket** (AWS, Cloudflare R2, MinIO, Backblaze, Wasabi, …). The app talks to that bucket **from the browser**.
- **AI runs on-device.** We don’t operate a backend that sees your files.
- **Access keys** are encrypted with your password on this device; the app locks after 15 minutes idle.
- Sensitive numbers (IBAN, ID, card numbers, birth dates, …) stay in the **full text**, not in titles or list previews.

<p align="center">
  <img src="docs/images/02-list.png" alt="Document list" width="48%" />
  <img src="docs/images/03-document.png" alt="Open document" width="48%" />
</p>
<p align="center">
  <img src="docs/images/01-unlock.png" alt="Unlock screen" width="48%" />
  <img src="docs/images/04-search.png" alt="Meaning search" width="48%" />
</p>

## What you can do

- 📷 Scan with the camera or upload photos / PDFs  
- ✂️ Crop and straighten (colours stay as photographed — no whitening filters)  
- 🏷️ Organise with your own labels, pin, archive, trash  
- 🔍 Search by meaning once the search index is ready  
- 📱 Install as a PWA (Add to Home Screen / Install app)

## Try it on your machine

You need **Node.js 20+**.

```bash
npm install
npm run models:fetch   # pulls bundled OCR (and other bundled weights) into public/models/
npm run dev            # open http://localhost:5173
```

Then open **⚙️ → ☁️ Storage**, point it at a bucket (see below), save keys, and scan something.

```bash
npm run build && npm run preview   # production static files in dist/
npm run test:unit                  # Vitest
npm run test:e2e                   # Playwright (fake S3, no real bucket)
```

Host `dist/` on any **HTTPS** static host (camera, WebGPU, service worker, and crypto need a secure context).

**Tip:** Filling in titles/dates with Qwen needs **WebGPU** (recent Chrome / Edge, or Safari 26 / iOS 26). OCR and meaning search still work without it.

## Set up your bucket (once)

1. Create a bucket (e.g. `documents`) at your provider.  
2. Create an access key that can **only** read/write/list **that** bucket (not an admin key — it will live in your browser).  
   - **Cloudflare R2:** *Manage API tokens → Object Read & Write → specific bucket*.  
   - **AWS:** IAM allowing `s3:ListBucket`, `GetObject`, `PutObject`, `DeleteObject` on that bucket only.  
3. Add CORS so your app origin may call the bucket (include `http://localhost:5173` while developing):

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

4. In the app (**⚙️ → ☁️ Storage**):

   | Field | AWS S3 | Cloudflare R2 | MinIO |
   |---|---|---|---|
   | Endpoint | `https://s3.<region>.amazonaws.com` | `https://<account-id>.r2.cloudflarestorage.com` | `https://minio.example.com` |
   | Region | e.g. `eu-central-1` | `auto` | `us-east-1` |
   | Path-style URLs | off (or on) | on | on |

   Enter access key, secret, and a password → **💾 Save keys** → **✅ Test**.

### Lock screen

Keys are encrypted with your password (PBKDF2 + AES-GCM) in this browser only. Forgotten password? Remove the keys and enter them again — **documents in the bucket are untouched**.

### No “offline folder” of documents

The bucket is the source of truth. Unlock / 🔄 Refresh loads the list from the bucket; opening a document fetches its pages. Settings, **encrypted** keys, and **downloaded AI models** are what stay on the device. Details for developers: [Storage format](#storage-format).

## Settings (short tour)

On start the app warms OCR, search, and metadata models in the background (“⬇️ Downloading models…”). Tap that banner (or **⚙️**) for:

🧠 Models · 📝 OCR · 🧾 Metadata · 🔍 Search · ☁️ Storage · 🏷️ Labels · 🐞 Advanced

## Models and licenses

Weights are **not** in git. Defaults can be fetched with `npm run models:fetch`; others download on first use and cache on the device. Check each license before you use it:

| Model | Job | Size | License |
|---|---|---|---|
| PP-OCRv6 tiny / medium | OCR | ≈ 12 MB (tiny, bundled) / 107 MB | Apache-2.0 |
| PaddleOCR-VL 1.6 (WebGPU) | OCR (desktop) | ≈ 1.9 GB | Apache-2.0 |
| Qwen2.5 0.5B / 1.5B, Qwen3.5 0.8B | Metadata (WebLLM) | ≈ 0.3–0.9 GB (1.5B can be bundled) | Apache-2.0 |
| IBM Granite Embedding 311M Multilingual R2 (ONNX) | Meaning search | ≈ 298 MB q8 (bundled) | Apache-2.0 |

Libraries and attribution: [NOTICE](NOTICE).

## How it works (for the curious)

```mermaid
flowchart LR
  subgraph Device["📱 / 💻 Your browser"]
    UI[App UI] --> Q[Processing queue]
    Q --> OCR["📝 PP-OCRv6 / PaddleOCR-VL"]
    Q --> LLM["🧾 Qwen via WebLLM"]
    Q --> EMB["🔍 Granite Embedding 311M R2"]
    UI --> IDB[("Encrypted keys + settings")]
    UI --> ST["S3 client in the browser"]
    Q --> ST
  end
  ST <-->|"HTTPS + CORS"| S3[("Your bucket")]
```

See [docs/architecture.md](docs/architecture.md) and [ADR 0001](docs/adr/0001-browser-only-pwa-with-direct-s3-storage.md).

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
| `index/search-embeddings.bin` | 🧠 Search index (DMV1) for **Granite Embedding 311M Multilingual R2**: `"DMV1"`, u32 header length, header JSON `{model, dim, quant: "int8", ids, updatedAt}` padded to 4 bytes, a Float32 scale per row, then Int8 × dim per row (rows L2-normalised, v ≈ q × scale). `model` is `granite-embedding-311m-multilingual-r2-q8`, `dim` is `768`. |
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
  models/                 bundled weights (fetched; not in git) — see public/models/README.md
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
- Search uses **IBM Granite Embedding 311M Multilingual R2** only; rebuild the index (⚙️ → 🔍 Search → 🔁 Rebuild) after upgrading from Granite 97M, EmbeddingGemma, or any other embedding model.
- No Arabic OCR with PP-OCRv6 (use PaddleOCR-VL on a desktop) and no automatic page rotation.

## License

[Apache License 2.0](LICENSE).
