# Contributing

Thanks for helping! Small, focused pull requests are easiest to review.

## Setup

1. Node.js 20+.
2. `npm install`
3. `npm run models:fetch` — downloads bundled weights into `public/models/` (PP-OCRv6 tiny, **IBM Granite Embedding 311M Multilingual R2**, optional Qwen 1.5B; also runs automatically before `npm run build`).
4. `npm run dev` and open http://localhost:5173.

## Guidelines

1. Keep the UX simple: English labels with emojis, light mode, mobile first.
2. Never change photo colours: crop and straighten only.
3. Keep private numbers (IBAN, ID, card numbers…) out of titles, previews and snippets (`src/lib/privacy.ts`).
4. Never commit keys, documents, or downloaded model weights (`.onnx` / large binaries are gitignored).
5. Before opening a PR, run:

   ```bash
   npm run typecheck
   npm run test:unit
   npm run test:e2e
   ```

## Project layout

```
src/
  App.tsx                 boot + unlock gate
  app/MainScreen.tsx      sidebar, list, scan, settings host
  components/             Unlock, Settings, DocDetail, CropEditor, …
  lib/                    settings, vault, S3, store, privacy, …
  ocr/ meta/ search/      on-device engines (workers)
public/models/            bundled OCR + Granite 311M (+ optional LLM; fetched, not in git)
e2e/                      Playwright end-to-end tests (fake S3)
tests/unit/               Vitest unit tests
scripts/                  model fetch and other tooling
docs/                     architecture.md + ADR + README images
```

Architecture overview: [docs/architecture.md](docs/architecture.md). To refresh README screenshots / the demo GIF:

```bash
npm run docs:capture
```

## Tests

- **Unit** (`npm run test:unit`): pure helpers (privacy, storage format, S3 URL rules).
- **E2E** (`npm run test:e2e`): Playwright against `vite preview`, with an in-memory fake S3 via route interception. No real bucket or model downloads required for the UI flows.

By contributing you agree that your contributions are licensed under the Apache License 2.0.
