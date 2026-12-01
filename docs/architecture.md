# Architecture

This is a **browser-only PWA**: a static Vite + React build with no application server. OCR, metadata LLMs and meaning-search embeddings run on the device; documents live in the user’s S3-compatible bucket. The design decision and constraints are recorded in [ADR 0001](adr/0001-browser-only-pwa-with-direct-s3-storage.md).

## Big picture

```mermaid
flowchart TB
  subgraph Browser["Browser tab"]
    UI[React UI<br/>App → MainScreen → DocDetail / Settings]
    Hub[Model hub<br/>lib/hub.ts]
    Q[Processing queue<br/>lib/docs.ts]
    Vault[Vault + settings<br/>IndexedDB]
    Cache[Model cache<br/>Cache Storage / OPFS]
    S3c[S3 client<br/>aws4fetch SigV4]
    UI --> Hub
    UI --> Q
    UI --> Vault
    UI --> S3c
    Q --> Hub
    Hub --> OCR[ocr/]
    Hub --> Meta[meta/ WebLLM]
    Hub --> Search[search/ transformers.js]
    OCR --> Cache
    Meta --> Cache
    Search --> Cache
    Q --> S3c
  end
  S3c <-->|"HTTPS + CORS"| Bucket[("User bucket")]
```

| Concern | Where | On device? |
| --- | --- | --- |
| UI shell, list, unlock | `src/App.tsx`, `src/app/MainScreen.tsx` | yes |
| Encrypted S3 keys + settings | `src/lib/vault.ts`, `src/lib/settings.ts`, IndexedDB | yes (keys only) |
| Document list / meta / files | `src/lib/store.ts`, `src/lib/docs.ts` | **no** — bucket is source of truth |
| OCR / LLM / embeddings | `src/ocr`, `src/meta`, `src/search` | yes (WASM / WebGPU) |
| Shared search index | `index/search-embeddings.bin` in the bucket | pulled into memory on unlock |

## Startup (non-blocking)

After unlock (or even before storage is fully set up), `startBackgroundSync()` in `src/lib/prefetch.ts` fires **without awaiting** from the UI:

1. **`loadVectors()`** — if the vault is unlocked and S3 is configured, fetch `index/search-embeddings.bin` (ETag-skipped when unchanged; falls back to legacy `index/vectors.bin`).
2. **`startPrefetch()`** — download or warm the selected OCR engine, Granite Embedding 311M, and unique metadata LLM keys from the configured model host. Already-cached models are skipped. Progress surfaces in the download banner via the hub.

The document list loads from the bucket in parallel (`store` refresh). The UI never waits for models or the index.

## Processing queue

`src/lib/docs.ts` owns an in-memory job queue (`enqueue` → OCR → metadata → embed → upload). Rules:

- One document job at a time.
- While the hub reports active **downloads**, the queue **pauses** and the list shows “⏸️ Waiting for models…”.
- Status badges (`queued` / `reading` / `metadata` / `ready`) are local UI state; durable fields live in `meta/<id>.json`.

## Model hub and memory

`src/lib/hub.ts` centralises phone-friendly rules:

1. **One engine kind in memory** (OCR ↔ meta ↔ search). Loading one calls `makeRoom()` to unload the others.
2. **One file at a time** into the model cache (`src/lib/modelcache.ts`), streamed so Safari does not buffer whole weights in RAM.
3. **Idle unload** — ~30 s on phones, ~3 min on desktops.
4. The hub drives the top banner (`⬇️ Downloading…`, `🧠 Loading…`) and queue pause flags.

Defaults download from **Hugging Face** and official **WebLLM** library URLs (⚙️ → 🐞 Advanced to override). Models are cached in the browser only — never written to the document bucket. The app uses `Cross-Origin-Embedder-Policy: credentialless`.

## Storage layout

The bucket layout matches the original server app so tools can share one bucket. Important keys:

- List index: `index/manifest.json` (+ shards), `index/fresh.json`, `index/overrides.json`
- Documents: `meta/<id>.json`, `files/<id>/…`
- Shared state: `state/user.json`, `config/labels.json`, `settings.json`
- Meaning search: `index/search-embeddings.bin` (DMV1 int8 rows)

Writes use ETag / `If-Match` where races matter (fresh/overrides, index append). The app does not delete objects; “delete” goes to shared trash in `state/user.json`. Full format notes are in the README → Storage format.

## Meaning search

Default (and only) search model: **IBM Granite Embedding 311M Multilingual R2** (Apache-2.0).

- HF weights: [`ibm-granite/granite-embedding-311m-multilingual-r2`](https://huggingface.co/ibm-granite/granite-embedding-311m-multilingual-r2)
- Browser ONNX: [`onnx-community/granite-embedding-311m-multilingual-r2-ONNX`](https://huggingface.co/onnx-community/granite-embedding-311m-multilingual-r2-ONNX) (q8 ≈ 298 MB), downloaded from the model host (may be multi-file `model_quantized.onnx` + `.onnx_data*`)
- Catalog key `granite-311m`; index header id `granite-embedding-311m-multilingual-r2-q8`; **768**-d vectors; CLS pooling (no E5/Gemma task prefixes)

Flow:

1. Passages / queries are embedded in `src/search/search.ts` (+ `embed.worker.ts` via transformers.js).
2. Rows are quantised and stored in `index/search-embeddings.bin` (`src/search/vectors.ts`).
3. Query-time ranking uses floor / span / z-score rules (`VEC_MODELS` in `vectors.ts`).
4. Documents embedded on this device since the last rebuild are merged in memory until the next save / `addVectors`.
5. Changing embedding model requires **🔁 Rebuild search index** — old rows (e.g. Granite 97M or EmbeddingGemma) are incompatible.

## Privacy

`src/lib/privacy.ts` strips IBAN, ID/MRZ-like numbers, card numbers, birth dates, etc. from titles, senders, previews and search snippets. Full OCR text in `meta/<id>.json` can still contain them.

## Tests (fake S3)

End-to-end tests under `e2e/` never talk to a real bucket or download models:

```mermaid
sequenceDiagram
  participant PW as Playwright
  participant App as vite preview
  participant Route as page.route fake S3
  PW->>App: goto /
  PW->>App: seed IndexedDB vault + settings
  PW->>Route: installFakeS3(FakeBucket)
  PW->>App: unlock + click through UI
  App->>Route: SigV4 HTTPS to fake endpoint
  Route-->>App: in-memory objects
```

- `e2e/helpers/fakeS3.ts` — in-memory bucket + CORS-ish responses.
- `e2e/helpers/seed.ts` — fast PBKDF2 vault, block HF/MLC downloads.
- `e2e/helpers/searchStub.ts` — deterministic `__DM_E2E_EMBED__` + seeded index for meaning search.
- Unit tests (`tests/unit/`) cover privacy, storage format, S3 URL rules, and DMV1 round-trip.

## Demo media

README screenshots and `docs/images/demo.gif` are regenerated with:

```bash
npm run docs:capture
```

That boots `vite preview`, drives the UI through Playwright with the in-memory fake S3 (same helpers as e2e), and writes stills under `docs/images/`.

## Related docs

- [ADR 0001 — Browser-only PWA with direct S3](adr/0001-browser-only-pwa-with-direct-s3-storage.md)
- [README — Run it / Storage format / Compatibility](../README.md)
- [CONTRIBUTING](../CONTRIBUTING.md)
