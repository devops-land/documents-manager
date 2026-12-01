/* ✂️ Crop + straighten ONLY. A page photo is cut along its four corners and its perspective is undone.
   Colours are never touched: no whitening, no contrast, no filters — every output pixel is a bilinear sample
   of the original photo. Rotation is in 90° steps chosen by the user (no automatic rotation). */
import DMDoc from "./docdetect.js";

export type Pt = [number, number];
/** Corners in 0..1 of the image: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Pt, Pt, Pt, Pt];

export const FULL: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]];
const MAX_SIDE = 3000;

export async function loadBitmap(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: "from-image" });
}

/** Find the page outline in a photo (small grayscale copy, ≈ 200 px). Falls back to the whole photo. */
export function detectQuad(bmp: ImageBitmap): Quad {
  const k = 200 / Math.max(bmp.width, bmp.height);
  const w = Math.max(16, Math.round(bmp.width * k)), h = Math.max(16, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (px[p] * 299 + px[p + 1] * 587 + px[p + 2] * 114) / 1000;
  try {
    const r = DMDoc.detect(gray, w, h) || DMDoc.detectLines(gray, w, h);
    if (r && r.area > 0.15 && r.quad?.length === 4) return r.quad.map((p) => [clamp01(p[0]), clamp01(p[1])]) as Quad;
  } catch { /* fall back */ }
  return FULL;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Homography that maps the unit square to the quad (in pixels). */
function squareToQuad(q: Pt[]): number[] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  let g = 0, h = 0;
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

/** Cut out the quad and straighten it. `turns` = clockwise quarter turns (0–3). Returns a JPEG. */
export async function cropStraighten(bmp: ImageBitmap, quad: Quad, turns: number, quality = 0.92): Promise<Blob> {
  const W0 = bmp.width, H0 = bmp.height;
  const q = quad.map(([x, y]) => [x * W0, y * H0]) as Pt[];
  let ow = (dist(q[0], q[1]) + dist(q[3], q[2])) / 2;
  let oh = (dist(q[0], q[3]) + dist(q[1], q[2])) / 2;
  const k = Math.min(1, MAX_SIDE / Math.max(ow, oh));
  ow = Math.max(8, Math.round(ow * k)); oh = Math.max(8, Math.round(oh * k));

  const isFull = quad.every((p, i) => Math.abs(p[0] - FULL[i][0]) < 1e-6 && Math.abs(p[1] - FULL[i][1]) < 1e-6);
  let out: OffscreenCanvas;
  if (isFull) {
    out = new OffscreenCanvas(ow, oh);
    out.getContext("2d")!.drawImage(bmp, 0, 0, ow, oh);
  } else {
    const src = new OffscreenCanvas(W0, H0);
    const sg = src.getContext("2d", { willReadFrequently: true })!;
    sg.drawImage(bmp, 0, 0);
    const sp = sg.getImageData(0, 0, W0, H0).data;
    src.width = src.height = 0;
    out = new OffscreenCanvas(ow, oh);
    const og = out.getContext("2d")!;
    const img = og.createImageData(ow, oh);
    const d = img.data;
    const [a, b, c, dd, e, f, g, h] = squareToQuad(q);
    for (let y = 0; y < oh; y++) {
      const v = (y + 0.5) / oh;
      for (let x = 0; x < ow; x++) {
        const u = (x + 0.5) / ow;
        const den = g * u + h * v + 1;
        const sx = (a * u + b * v + c) / den - 0.5, sy = (dd * u + e * v + f) / den - 0.5;
        const x0 = Math.max(0, Math.min(W0 - 1, Math.floor(sx))), y0 = Math.max(0, Math.min(H0 - 1, Math.floor(sy)));
        const x1 = Math.min(W0 - 1, x0 + 1), y1 = Math.min(H0 - 1, y0 + 1);
        const fx = Math.min(1, Math.max(0, sx - x0)), fy = Math.min(1, Math.max(0, sy - y0));
        const i00 = (y0 * W0 + x0) * 4, i10 = (y0 * W0 + x1) * 4, i01 = (y1 * W0 + x0) * 4, i11 = (y1 * W0 + x1) * 4;
        const o = (y * ow + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = sp[i00 + ch] * (1 - fx) + sp[i10 + ch] * fx;
          const bot = sp[i01 + ch] * (1 - fx) + sp[i11 + ch] * fx;
          d[o + ch] = top * (1 - fy) + bot * fy;
        }
        d[o + 3] = 255;
      }
    }
    og.putImageData(img, 0, 0);
  }
  const t = ((turns % 4) + 4) % 4;
  if (t) {
    const r = new OffscreenCanvas(t % 2 ? oh : ow, t % 2 ? ow : oh);
    const rg = r.getContext("2d")!;
    rg.translate(r.width / 2, r.height / 2);
    rg.rotate((t * Math.PI) / 2);
    rg.drawImage(out, -ow / 2, -oh / 2);
    out = r;
  }
  // WebP when the browser can encode it (smaller, same layout as other tools), else JPEG — check blob.type
  const webp = await out.convertToBlob({ type: "image/webp", quality });
  return webp.type === "image/webp" ? webp : out.convertToBlob({ type: "image/jpeg", quality });
}
