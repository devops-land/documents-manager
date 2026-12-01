import { test, expect } from "@playwright/test";
import { FakeBucket, installFakeS3 } from "./helpers/fakeS3";
import { installSearchEmbedStub, seedSearchIndex } from "./helpers/searchStub";
import { blockModelDownloads, seedStorageSettings, seedVault, TEST_PASSWORD } from "./helpers/seed";
import { DEMO_DOCS } from "./helpers/session";

test.describe("meaning search", () => {
  test("finds the electricity bill by meaning and not the rent receipt", async ({ page }) => {
    const bucket = new FakeBucket();
    bucket.seedMeta([...DEMO_DOCS]);
    seedSearchIndex(bucket);

    await installSearchEmbedStub(page);
    await installFakeS3(page, bucket);
    await blockModelDownloads(page);

    await page.goto("/");
    await expect(page.getByTestId("app-shell").or(page.getByTestId("unlock-screen")).or(page.getByTestId("setup-screen")).or(page.getByTestId("app-booting"))).toBeVisible({ timeout: 15_000 });
    await seedStorageSettings(page);
    await seedVault(page);
    await page.reload();

    await expect(page.getByTestId("unlock-screen")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("unlock-password").fill(TEST_PASSWORD);
    await page.getByTestId("unlock-submit").click();
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 20_000 });

    await page.getByLabel("Search").fill("utility power charge");
    await page.getByLabel("Search").press("Enter");

    await expect(page.getByRole("heading", { name: /Search/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Similar meaning/)).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toHaveCount(0);
  });
});
