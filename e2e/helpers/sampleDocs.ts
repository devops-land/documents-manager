/* Seed fake S3 with real sample page images (Wikimedia Commons) for demos / README capture. */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { FakeBucket } from "./fakeS3";

const dir = join(process.cwd(), "e2e", "fixtures", "samples");

export const SAMPLE_FILES = {
  electricity: {
    file: "electricity-bill.jpg",
    type: "image/jpeg",
    pageKey: (id: string) => `files/${id}/page-0.jpg`,
    /** Wikimedia Commons — CC BY-SA 4.0 (see e2e/fixtures/samples/ATTRIBUTION.md) */
    source: "File:20151210E electricity bill 2015.jpg",
  },
  rent: {
    file: "invoice.png",
    type: "image/png",
    pageKey: (id: string) => `files/${id}/page-0.png`,
    source: "File:Ukazkova faktura.png (public domain)",
  },
} as const;

/** Attach sample page + thumb keys to already-seeded meta/<id>.json objects. */
export function seedSamplePages(
  bucket: FakeBucket,
  docs: { id: string; sample: keyof typeof SAMPLE_FILES; ocr?: string }[],
) {
  for (const d of docs) {
    const s = SAMPLE_FILES[d.sample];
    const path = join(dir, s.file);
    if (!existsSync(path)) {
      throw new Error(`Missing sample image ${path}. Run: npm run docs:capture (downloads once) or see e2e/fixtures/samples/ATTRIBUTION.md`);
    }
    const bytes = new Uint8Array(readFileSync(path));
    const page = s.pageKey(d.id);
    bucket.put(page, bytes, s.type);
    // Reuse the page as the list thumbnail (content-type is enough for <img>).
    const thumb = `files/${d.id}/thumb${s.file.endsWith(".png") ? ".png" : ".jpg"}`;
    bucket.put(thumb, bytes, s.type);

    const meta = bucket.json(`meta/${d.id}.json`) as Record<string, unknown> | null;
    if (!meta) continue;
    meta.files = { pages: [page], thumb };
    meta.pageCount = 1;
    meta.thumb = thumb;
    if (d.ocr) meta.ocrPages = [d.ocr];
    bucket.put(`meta/${d.id}.json`, JSON.stringify(meta), "application/json; charset=utf-8");
  }
}
