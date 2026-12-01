/* PDF pages → images (pdf.js, in its own worker), plus each page's embedded text. */
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
export const PDF_MAX_PAGES = 200;

/* embedded text of a page (same rule as the original app: items joined, line ends kept) */
function pageText(tc: { items: unknown[] }): string {
  let s = "";
  for (const it of tc.items as { str?: string; hasEOL?: boolean }[]) { s += it.str || ""; if (it.hasEOL) s += "\n"; else if (it.str && !/\s$/.test(it.str)) s += " "; }
  return s.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
}

/** Render up to `maxPages` pages, long side ≈ 2,400 px (the original app's OCR size), on white. Calls `onPage` for each (one page in memory at
    a time) with the page image and its embedded text ("" for scans). Returns the PDF's real page count. */
export async function forEachPdfPage(bytes: Uint8Array, maxPages: number,
  onPage: (bmp: ImageBitmap, index: number, total: number, text: string) => Promise<void>): Promise<number> {
  let pdf;
  try { pdf = await getDocument({ data: bytes.slice() }).promise; }
  catch (e) { throw new Error(/password/i.test(String((e as Error)?.name || (e as Error)?.message)) ? "🔒 This PDF has a password. Remove it and try again." : "⚠️ This PDF can't be opened: " + (e as Error)?.message); }
  try {
    const total = pdf.numPages;
    const n = Math.min(total, maxPages, PDF_MAX_PAGES);
    for (let i = 1; i <= n; i++) {
      const page = await pdf.getPage(i);
      let text = "";
      try { text = pageText(await page.getTextContent()); } catch { text = ""; }
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(4, 2400 / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: g, viewport: vp }).promise;
      const bmp = await createImageBitmap(canvas);
      canvas.width = canvas.height = 0;
      page.cleanup();
      await onPage(bmp, i - 1, total, text);
    }
    return total;
  } finally {
    await pdf.destroy();
  }
}
