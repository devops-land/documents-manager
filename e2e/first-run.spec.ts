import { test, expect } from "@playwright/test";
import { blockModelDownloads } from "./helpers/seed";

test.describe("first run (no vault)", () => {
  test.beforeEach(async ({ page }) => {
    await blockModelDownloads(page);
    await page.goto("/");
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 15_000 });
  });

  test("shows empty state and storage setup hint", async ({ page }) => {
    await expect(page.getByTestId("empty-state")).toBeVisible();
    await expect(page.getByText(/Set up .*Storage/i)).toBeVisible();
    await expect(page.getByRole("heading", { name: "No documents found" })).toBeVisible();
  });

  test("opens settings and storage section", async ({ page }) => {
    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /Storage/i }).click();
    await expect(page.getByRole("dialog", { name: /Settings/i })).toBeVisible();
    await expect(page.getByTestId("s3-endpoint")).toBeVisible();
    await expect(page.getByTestId("s3-save-keys")).toBeVisible();
  });

  test("opens scan picker", async ({ page }) => {
    await page.getByTestId("open-scan").click();
    await expect(page.getByRole("dialog", { name: /Add a document/i })).toBeVisible();
    await expect(page.getByText("Scan with camera")).toBeVisible();
    await expect(page.getByText(/Upload PDF/i)).toBeVisible();
  });
});
