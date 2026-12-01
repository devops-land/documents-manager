import { test, expect } from "@playwright/test";
import { FakeBucket, FAKE_BUCKET, FAKE_ENDPOINT, FAKE_REGION, installFakeS3 } from "./helpers/fakeS3";
import { blockModelDownloads } from "./helpers/seed";

test.describe("first run (no vault)", () => {
  test.beforeEach(async ({ page }) => {
    await blockModelDownloads(page);
    await page.goto("/");
    await expect(page.getByTestId("setup-screen")).toBeVisible({ timeout: 15_000 });
  });

  test("shows setup page with storage fields", async ({ page }) => {
    await expect(page.getByRole("heading", { name: /Documents Manager/i })).toBeVisible();
    await expect(page.getByText(/OCR and AI run on this device/i)).toBeVisible();
    await expect(page.getByTestId("s3-endpoint")).toBeVisible();
    await expect(page.getByTestId("s3-save-keys")).toBeVisible();
    await expect(page.getByTestId("s3-save-keys")).toContainText(/Save and continue/i);
  });

  test("shows what you need beforehand", async ({ page }) => {
    await page.getByText(/What you need beforehand/i).click();
    await expect(page.getByText(/CORS rule/i)).toBeVisible();
  });

  test("stays on setup when passwords do not match", async ({ page }) => {
    await page.getByTestId("s3-endpoint").fill(FAKE_ENDPOINT);
    await page.getByTestId("s3-bucket").fill(FAKE_BUCKET);
    await page.getByTestId("s3-access-key").fill("AKIA_TEST_KEY_0001");
    await page.getByTestId("s3-secret-key").fill("test-secret-key-value");
    await page.getByTestId("s3-password").fill("test-password-123");
    await page.getByTestId("s3-password-repeat").fill("different-password");
    await page.getByTestId("s3-save-keys").click();

    await expect(page.getByTestId("setup-screen")).toBeVisible();
    await expect(page.getByTestId("s3-status")).toContainText(/do not match/i);
    await expect(page.getByTestId("app-shell")).toHaveCount(0);
  });

  test("stays on setup when the bucket cannot be reached", async ({ page }) => {
    // No fake S3 route — the browser cannot reach s3.test.local.
    await page.getByTestId("s3-endpoint").fill(FAKE_ENDPOINT);
    await page.getByTestId("s3-bucket").fill(FAKE_BUCKET);
    await page.getByTestId("s3-region").fill(FAKE_REGION);
    await page.getByTestId("s3-path-style").check();
    await page.getByTestId("s3-access-key").fill("AKIA_TEST_KEY_0001");
    await page.getByTestId("s3-secret-key").fill("test-secret-key-value");
    await page.getByTestId("s3-password").fill("test-password-123");
    await page.getByTestId("s3-password-repeat").fill("test-password-123");
    await page.getByTestId("s3-save-keys").click();

    await expect(page.getByTestId("s3-status")).toContainText(/❌/, { timeout: 30_000 });
    await expect(page.getByTestId("setup-screen")).toBeVisible();
    await expect(page.getByTestId("app-shell")).toHaveCount(0);
  });

  test("completes setup into the main app", async ({ page }) => {
    const bucket = new FakeBucket();
    bucket.seedMeta([]);
    await installFakeS3(page, bucket);
    // Routes are live for this page; reload so settings start clean with the fake endpoint ready.
    await page.reload();
    await expect(page.getByTestId("setup-screen")).toBeVisible({ timeout: 15_000 });

    await page.getByTestId("s3-endpoint").fill(FAKE_ENDPOINT);
    await page.getByTestId("s3-bucket").fill(FAKE_BUCKET);
    await page.getByTestId("s3-region").fill(FAKE_REGION);
    await page.getByTestId("s3-path-style").check();
    await page.getByTestId("s3-access-key").fill("AKIA_TEST_KEY_0001");
    await page.getByTestId("s3-secret-key").fill("test-secret-key-value");
    await page.getByTestId("s3-password").fill("test-password-123");
    await page.getByTestId("s3-password-repeat").fill("test-password-123");
    await page.getByTestId("s3-save-keys").click();

    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("empty-state")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No documents found" })).toBeVisible();
  });
});
