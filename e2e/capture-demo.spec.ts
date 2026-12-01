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
import { DEMO_DOCS } from "./helpers/session";

const outDir = join(process.cwd(), "docs", "images");
const run = !!process.env.CAPTURE_DEMO;

function pngToGif(paths: string[], dest: string, delayCs = 160) {
  const enc = GIFEncoder();
  let w = 0, h = 0;
  for (const p of paths) {
    const png = PNG.sync.read(readFileSync(p));
    // Downscale ~0.8 for a smaller README GIF
    const scale = 0.8;
    const tw = Math.max(1, Math.round(png.width * scale));
    const th = Math.max(1, Math.round(png.height * scale));
    const rgba = new Uint8Array(tw * th * 4);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const sx = Math.min(png.width - 1, Math.floor(x / scale));
        const sy = Math.min(png.height - 1, Math.floor(y / scale));
        const si = (sy * png.width + sx) * 4;
        const di = (y * tw + x) * 4;
        rgba[di] = png.data[si];
        rgba[di + 1] = png.data[si + 1];
        rgba[di + 2] = png.data[si + 2];
        rgba[di + 3] = 255;
      }
    }
    w = tw; h = th;
    const palette = quantize(rgba, 128);
    const index = applyPalette(rgba, palette);
    enc.writeFrame(index, w, h, { palette, delay: delayCs });
  }
  enc.finish();
  writeFileSync(dest, Buffer.from(enc.bytes()));
}

test.describe("docs media capture", () => {
  test.skip(!run, "Set CAPTURE_DEMO=1 (npm run docs:capture)");

  test("screenshots + demo.gif", async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    for (const f of readdirSync(outDir)) {
      if (f.startsWith("_frame-") || f.endsWith(".png") || f === "demo.gif" || f === "README.md") unlinkSync(join(outDir, f));
    }

    const bucket = new FakeBucket();
    bucket.seedMeta([...DEMO_DOCS]);
    seedSearchIndex(bucket);
    await installSearchEmbedStub(page);
    await installFakeS3(page, bucket);
    await blockModelDownloads(page);

    await page.setViewportSize({ width: 1100, height: 720 });
    await page.goto("/");
    await expect(page.getByTestId("app-shell").or(page.getByTestId("unlock-screen")).or(page.getByTestId("app-booting"))).toBeVisible({ timeout: 20_000 });
    await seedStorageSettings(page);
    await seedVault(page);
    await page.reload();
    await expect(page.getByTestId("unlock-screen")).toBeVisible({ timeout: 15_000 });

    const hideHubBanner = async () => {
      await page.addStyleTag({ content: "button.ai-load,.ai-load{display:none!important}" });
    };

    const frames: string[] = [];
    const frame = async (label: string) => {
      await hideHubBanner();
      const name = `_frame-${String(frames.length).padStart(2, "0")}.png`;
      const path = join(outDir, name);
      await page.screenshot({ path, type: "png" });
      frames.push(path);
      console.log("frame", label, path);
    };
    const still = async (name: string) => {
      await hideHubBanner();
      const path = join(outDir, name);
      await page.screenshot({ path, type: "png" });
      console.log("shot", path);
    };

    await still("01-unlock.png");
    await frame("unlock");

    await page.getByTestId("unlock-password").fill(TEST_PASSWORD);
    await frame("password");
    await page.getByTestId("unlock-submit").click();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await still("02-list.png");
    await frame("list");

    await page.getByRole("listitem").filter({ hasText: "Electricity bill" }).click();
    await expect(page.getByTestId("doc-pane")).toBeVisible();
    await page.waitForTimeout(400);
    await still("03-document.png");
    await frame("document");

    await page.getByRole("button", { name: /Close the document/i }).click();
    await page.waitForTimeout(250);

    await page.getByLabel("Search").fill("utility power charge");
    await page.getByLabel("Search").press("Enter");
    await expect(page.getByRole("heading", { name: /Search/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(400);
    await still("04-search.png");
    await frame("search");

    const gif = join(outDir, "demo.gif");
    pngToGif(frames, gif, 170);
    console.log("wrote", gif);
    for (const f of frames) unlinkSync(f);

    writeFileSync(join(outDir, "README.md"), `# Demo images

Generated by \`npm run docs:capture\` (Playwright + fake S3). Do not edit by hand.

| File | Scene |
| --- | --- |
| \`01-unlock.png\` | Password unlock |
| \`02-list.png\` | Document list |
| \`03-document.png\` | Open document |
| \`04-search.png\` | Meaning search |
| \`demo.gif\` | Short walkthrough |
`);
  });
});