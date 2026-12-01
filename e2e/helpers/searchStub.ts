/* Deterministic meaning-search stub for e2e: fake embeddings + a seeded index/search-embeddings.bin.
   Electricity → axis 0, Rent → axis 1; filler rows keep z-score / floor rules happy. */
import type { Page } from "@playwright/test";
import { FakeBucket } from "./fakeS3";

export const SEARCH_DIM = 768;
export const SEARCH_MODEL_ID = "granite-embedding-311m-multilingual-r2-q8";

/** Unit vector along `axis` (length SEARCH_DIM). */
export function axisVec(axis: number, dim = SEARCH_DIM): Float32Array {
  const v = new Float32Array(dim);
  v[axis] = 1;
  return v;
}

function quantize(vec: Float32Array) {
  let ss = 0;
  for (const x of vec) ss += x * x;
  const nrm = Math.sqrt(ss) || 1;
  let mx = 0;
  for (const x of vec) mx = Math.max(mx, Math.abs(x / nrm));
  const scale = mx / 127 || 1;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(vec[i] / nrm / scale)));
  return { q, scale };
}

function vecBuild(hdr: { model: string; dim: number; quant: string; ids: string[]; updatedAt?: string }, scales: Float32Array, data: Int8Array): Uint8Array {
  const hb = new TextEncoder().encode(JSON.stringify(hdr));
  const hlen = hb.length;
  const pad = (4 - ((8 + hlen) % 4)) % 4;
  const out = new Uint8Array(8 + hlen + pad + scales.byteLength + data.byteLength);
  out.set([68, 77, 86, 49]);
  new DataView(out.buffer).setUint32(4, hlen + pad, true);
  out.set(hb, 8);
  out.fill(32, 8 + hlen, 8 + hlen + pad);
  out.set(new Uint8Array(scales.buffer, scales.byteOffset, scales.byteLength), 8 + hlen + pad);
  out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 8 + hlen + pad + scales.byteLength);
  return out;
}

/** Put index/search-embeddings.bin: electricity on axis 0, rent on axis 1, plus near-zero fillers for ranking stats. */
export function seedSearchIndex(bucket: FakeBucket) {
  const ids = ["doc-electricity", "doc-rent", ...Array.from({ length: 8 }, (_, i) => `filler-${i}`)];
  const scales = new Float32Array(ids.length);
  const data = new Int8Array(ids.length * SEARCH_DIM);
  ids.forEach((id, k) => {
    const axis = id === "doc-electricity" ? 0 : id === "doc-rent" ? 1 : 2 + (k % 10);
    const { q, scale } = quantize(axisVec(Math.min(axis, SEARCH_DIM - 1)));
    scales[k] = scale;
    data.set(q, k * SEARCH_DIM);
  });
  const bin = vecBuild(
    { model: SEARCH_MODEL_ID, dim: SEARCH_DIM, quant: "int8", ids, updatedAt: "2026-03-01T00:00:00.000Z" },
    scales,
    data,
  );
  bucket.put("index/search-embeddings.bin", bin, "application/octet-stream");
}

/** Install window.__DM_E2E_EMBED__ before the app boots (addInitScript). */
export async function installSearchEmbedStub(page: Page) {
  await page.addInitScript(({ dim }) => {
    const axis = (n: number) => {
      const v = new Float32Array(dim);
      v[n] = 1;
      return v;
    };
    window.__DM_E2E_EMBED__ = (text: string) => {
      const t = text.toLowerCase();
      if (/electric|power|bill|utility|strom|energie/.test(t)) return axis(0);
      if (/rent|landlord|lease|miete|housing/.test(t)) return axis(1);
      return axis(3); // unrelated → should not beat floor/z-score vs real docs
    };
  }, { dim: SEARCH_DIM });
}
