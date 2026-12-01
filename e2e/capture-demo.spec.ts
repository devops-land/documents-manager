/* Optional README media capture. Run: npm run docs:capture
   Writes docs/images/{01-unlock,02-list,03-document,04-search}.png and demo.gif. */
import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import gifenc from "gifenc";
const { GIFEncoder, quantize, applyPalette } = gifenc;
import { FakeBucket, installFakeS3 } from "./helpers/fakeS3";
import { installSearchEmbedStub, seedSearchIndex } from "./helpers/searchStub";
import { blockModelDownloads, seedStorageSettings, seedVault, TEST_PASSWORD } from "./helpers/seed";
import { seedSamplePages } from "./helpers/sampleDocs";
import { DEMO_DOCS } from "./helpers/session";

const outDir = join(process.cwd(), "docs", "images");
const run = !!process.env.CAPTURE_DEMO;

/** Sharp-ish GIF: native resolution, 256 colours, long holds (delay is 1/100s). */
function pngToGif(paths: string[], dest: string, delayCs: number) {
  const enc = GIFEncoder();
  for (const p of paths) {
    const png = PNG.sync.read(readFileSync(p));
    const { width: w, height: h, data } = png;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = data[i * 4];
      rgba[i * 4 + 1] = data[i * 4 + 1];
      rgba[i * 4 + 2] = data[i * 4 + 2];
      rgba[i * 4 + 3] = 255;
    }
    const palette = quantize(rgba, 256);
    const index = applyPalette(rgba, palette);
    enc.writeFrame(index, w, h, { palette, delay: delayCs });
  }
  enc.finish();
  writeFileSync(dest, Buffer.from(enc.bytes()));
}

test.describe("docs media capture", () => {
  test.skip(!run, "Set CAPTURE_DEMO=1 (npm run docs:capture)");
  test.setTimeout(180_000);

  test("screenshots + demo.gif", async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    for (const f of readdirSync(outDir)) {
      if (f.startsWith("_frame-") || f.endsWith(".png") || f === "demo.gif" || f === "README.md") unlinkSync(join(outDir, f));
    }

    const bucket = new FakeBucket();
    bucket.seedMeta([...DEMO_DOCS]);
    seedSamplePages(bucket, [
      {
        id: "doc-electricity",
        sample: "electricity",
        ocr: "City Power\nElectricity bill\nAccount 48291\nAmount due $84.20\nDue 1 March 2026",
      },
      {
        id: "doc-rent",
        sample: "rent",
        ocr: "Landlord\nRent receipt\nFebruary 2026\nAmount paid in full",
      },
    ]);
    seedSearchIndex(bucket);
    await installSearchEmbedStub(page);
    await installFakeS3(page, bucket);
    await blockModelDownloads(page);

    // 1× CSS pixels → sharper GIF (2× retina looked muddy after palette quantisation).
    await page.setViewportSize({ width: 1120, height: 720 });
    await page.goto("/");
    await expect(page.getByTestId("app-shell").or(page.getByTestId("unlock-screen")).or(page.getByTestId("setup-screen")).or(page.getByTestId("app-booting"))).toBeVisible({ timeout: 20_000 });
    await seedStorageSettings(page);
    await seedVault(page);
    await page.reload();
    await expect(page.getByTestId("unlock-screen")).toBeVisible({ timeout: 15_000 });

    const hideHubBanner = async () => {
      await page.addStyleTag({ content: "button.ai-load,.ai-load{display:none!important}" });
    };

    const frames: string[] = [];
    /** Hold a scene longer by repeating the same PNG in the GIF. */
    const frame = async (label: string, holds = 1) => {
      await hideHubBanner();
      const name = `_frame-${String(frames.length).padStart(2, "0")}.png`;
      const path = join(outDir, name);
      await page.screenshot({ path, type: "png", animations: "disabled" });
      frames.push(path);
      for (let i = 1; i < holds; i++) frames.push(path);
      console.log("frame", label, path, `×${holds}`);
    };
    const still = async (name: string) => {
      await hideHubBanner();
      const path = join(outDir, name);
      await page.screenshot({ path, type: "png", animations: "disabled" });
      console.log("shot", path);
    };

    await still("01-unlock.png");
    await frame("unlock", 2);

    await page.getByTestId("unlock-password").click();
    await page.getByTestId("unlock-password").pressSequentially(TEST_PASSWORD, { delay: 45 });
    await frame("password", 2);

    await page.getByTestId("unlock-submit").click();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 20_000 });
    // Wait for sample thumbnails to paint in the list.
    await expect(page.locator(".att img").first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(800);
    await still("02-list.png");
    await frame("list", 3);

    await page.getByRole("listitem").filter({ hasText: "Electricity bill" }).click();
    await expect(page.getByTestId("doc-pane")).toBeVisible();
    await expect(page.locator(".pthumb img, .pages-sec img").first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(900);
    await still("03-document.png");
    await frame("document", 3);

    await page.getByRole("button", { name: /Close the document/i }).click();
    await page.waitForTimeout(400);
    await frame("list-again", 1);

    await page.getByLabel("Search").click();
    await page.getByLabel("Search").pressSequentially("utility power charge", { delay: 35 });
    await frame("search-typed", 1);
    await page.getByLabel("Search").press("Enter");
    await expect(page.getByRole("heading", { name: /Search/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(700);
    await still("04-search.png");
    await frame("search", 3);

    const gif = join(outDir, "demo.gif");
    // ~2.4s per unique frame slot (holds multiply)
    pngToGif(frames, gif, 240);
    console.log("wrote", gif, `(${frames.length} slots)`);
    for (const f of new Set(frames)) unlinkSync(f);

    writeFileSync(join(outDir, "README.md"), `# Demo images

Generated by \`npm run docs:capture\` (Playwright + fake S3 + Wikimedia sample pages).

| File | Scene |
| --- | --- |
| \`01-unlock.png\` | Password unlock |
| \`02-list.png\` | Document list |
| \`03-document.png\` | Open document |
| \`04-search.png\` | Meaning search |
| \`demo.gif\` | Walkthrough (slower, sample scans) |

Sample page images and licenses: [\`e2e/fixtures/samples/ATTRIBUTION.md\`](../../e2e/fixtures/samples/ATTRIBUTION.md).
`);
  });
});
