import { describe, expect, it } from "vitest";
import { quantize, vecBuild, vecParse } from "../../src/search/vectors";

describe("search-embeddings.bin format", () => {
  it("round-trips header, scales and quantized rows", () => {
    const dim = 8;
    const a = new Float32Array(dim); a[0] = 1;
    const b = new Float32Array(dim); b[1] = 1;
    const qa = quantize(a);
    const qb = quantize(b);
    const scales = new Float32Array([qa.scale, qb.scale]);
    const data = new Int8Array(dim * 2);
    data.set(qa.q, 0);
    data.set(qb.q, dim);
    const bin = vecBuild(
      { model: "granite-embedding-311m-multilingual-r2-q8", dim, quant: "int8", ids: ["doc-a", "doc-b"], updatedAt: "2026-01-01T00:00:00.000Z" },
      scales,
      data,
    );
    const parsed = vecParse(bin.buffer);
    expect(parsed).not.toBeNull();
    expect(parsed!.hdr.ids).toEqual(["doc-a", "doc-b"]);
    expect(parsed!.hdr.model).toBe("granite-embedding-311m-multilingual-r2-q8");
    expect(parsed!.hdr.dim).toBe(dim);
    expect(Array.from(parsed!.scales)).toEqual(Array.from(scales));
    expect(Array.from(parsed!.data)).toEqual(Array.from(data));
  });

  it("quantize keeps a unit axis vector recoverable with high cosine", () => {
    const dim = 32;
    const v = new Float32Array(dim); v[0] = 1;
    const { q, scale } = quantize(v);
    // Reconstruct approximate float row the way semantic() does: q[i] * scale
    let dot = 0, nq = 0;
    for (let i = 0; i < dim; i++) {
      const x = q[i] * scale;
      dot += v[i] * x;
      nq += v[i] * v[i];
    }
    const cos = dot / (Math.sqrt(nq) || 1);
    expect(cos).toBeGreaterThan(0.99);
  });
});
