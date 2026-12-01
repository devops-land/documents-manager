import { test, expect } from "@playwright/test";
import { FakeBucket, FAKE_BUCKET, FAKE_ENDPOINT, FAKE_REGION, installFakeS3 } from "./helpers/fakeS3";
import { blockModelDownloads } from "./helpers/seed";

test.describe("storage setup", () => {
  test("saves keys and tests the fake bucket connection", async ({ page }) => {
    const bucket = new FakeBucket();
    bucket.seedMeta([]);
    await installFakeS3(page, bucket);
    await blockModelDownloads(page);

    await page.goto("/");
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 15_000 });

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /Storage/i }).click();

    await page.getByTestId("s3-endpoint").fill(FAKE_ENDPOINT);
    await page.getByTestId("s3-bucket").fill(FAKE_BUCKET);
    await page.getByTestId("s3-region").fill(FAKE_REGION);
    await page.getByTestId("s3-path-style").check();

    await page.getByTestId("s3-access-key").fill("AKIA_TEST_KEY_0001");
    await page.getByTestId("s3-secret-key").fill("test-secret-key-value");
    await page.getByTestId("s3-password").fill("test-password-123");
    await page.getByTestId("s3-password-repeat").fill("test-password-123");
    await page.getByTestId("s3-save-keys").click();

    await expect(page.getByTestId("s3-status")).toContainText(/Saved/i, { timeout: 60_000 });

    await page.getByTestId("s3-test").click();
    await expect(page.getByTestId("s3-status")).toContainText(/Connected/i, { timeout: 15_000 });
  });
});
