import { test, expect } from "@playwright/test";
import { FakeBucket, installFakeS3 } from "./helpers/fakeS3";
import { blockModelDownloads, seedStorageSettings, seedVault, TEST_PASSWORD } from "./helpers/seed";

test.describe("unlock", () => {
  test("prompts for password when vault exists, then shows the list", async ({ page }) => {
    const bucket = new FakeBucket();
    bucket.seedMeta([
      { id: "doc-electricity", title: "Electricity bill", sender: "City Power", date: "2026-03-01", labels: ["Finance"] },
      { id: "doc-rent", title: "Rent receipt", sender: "Landlord", date: "2026-02-01", labels: ["Housing"] },
    ]);
    await installFakeS3(page, bucket);
    await blockModelDownloads(page);

    await page.goto("/");
    await expect(page.getByTestId("app-shell").or(page.getByTestId("unlock-screen")).or(page.getByTestId("setup-screen")).or(page.getByTestId("app-booting"))).toBeVisible({ timeout: 15_000 });

    await seedStorageSettings(page);
    await seedVault(page);
    await page.reload();

    await expect(page.getByTestId("unlock-screen")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("unlock-password").fill("wrong-password");
    await page.getByTestId("unlock-submit").click();
    await expect(page.getByTestId("unlock-error")).toContainText(/Wrong password/i);

    await page.getByTestId("unlock-password").fill(TEST_PASSWORD);
    await page.getByTestId("unlock-submit").click();

    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("City Power")).toBeVisible();
    await expect(page.getByText("Rent receipt")).toBeVisible();
  });
});
