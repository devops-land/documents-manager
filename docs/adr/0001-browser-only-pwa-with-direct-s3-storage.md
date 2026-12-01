# ADR 0001: Browser-only PWA with direct S3 storage

Status: accepted

## Context

The original Documents Manager was a private web app: a server (an edge worker) stored documents in an object
storage bucket behind a login proxy, and the phone or laptop did OCR and AI on the device. To open-source it,
anybody should be able to run it without operating a server, and without the project ever seeing their documents
or keys.

## Decision

- The app is a static React + Vite PWA. There is no backend. It can be hosted on any static host or run locally.
- No document data is kept on the device (no local database, no file cache, no offline mode). The app reads
  and writes the bucket directly from the browser to an S3-compatible bucket the user owns (AWS S3, R2, MinIO, B2, …),
  signed with SigV4 in the browser (aws4fetch). The bucket needs a CORS rule for the app's origin.
- The bucket uses the original server version's layout (`meta/<id>.json`, `files/<id>/…`, `state/user.json`,
  `config/labels.json`; README → Storage format) so both can share one bucket without migration. The app never
  deletes objects; deleting adds to the shared Trash.
- On unlock / 🔄 Refresh the list is read from the original server's list index (`index/manifest.json` + shards,
  `index/fresh.json`, `index/overrides.json`): a few requests instead of one per document. `meta/<id>.json` is read
  when a document is opened. New documents are added to `index/fresh.json` and edits to `index/overrides.json`
  (ETag-guarded, same schema as the server), so both apps stay in step. Buckets without an index fall back to
  reading every `meta/<id>.json`. Files and thumbnails are fetched on demand into memory. Every change is
  written straight to the bucket (no sync, no conflict copies; the last write wins).
- Only settings, the encrypted keys and AI model caches are stored in the browser; older local document data is
  deleted on start.
- The S3 keys are encrypted with a user password: PBKDF2-SHA-256 (600,000 rounds) → AES-256-GCM, stored in
  IndexedDB. The app shows an unlock screen on every open and forgets the plain keys after 15 minutes idle.
- OCR (PP-OCRv6 via onnxruntime-web), metadata (IBM Granite 4.0 Nano via transformers.js; optional Qwen via WebLLM) and meaning-search
  embeddings (**IBM Granite Embedding 311M Multilingual R2** via transformers.js, Apache-2.0) all run on the device.
  Models download from Hugging Face / official WebLLM libs on first use and are cached in the browser (not in the document bucket).
- Memory rules for phones: one model in memory at a time, downloads one file at a time streamed into the cache,
  document processing pauses while models download, idle models unload (30 s on phones, 3 min on desktops).
- Privacy rule: ID numbers, MRZ, dates/places of birth, IBAN/BIC, card and terminal numbers appear only in the
  full text, never in titles, the sender, previews or search snippets.

## Consequences

- No server to run or pay for; the user's data and keys never pass through the project.
- A stolen unlocked device or a malicious script on the same origin could still read the keys while unlocked:
  users should create a key scoped to one bucket.
- The bucket is the only copy: the app needs a connection, and a document still being read is lost if the tab closes.
- Big models need WebGPU and enough memory; phones are limited to the smaller models.
