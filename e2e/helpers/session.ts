/* Shared e2e setup: fake S3 + vault unlock into the document list. */
import { expect, type Page } from "@playwright/test";
import { FakeBucket, installFakeS3 } from "./fakeS3";
import { blockModelDownloads, seedStorageSettings, seedVault, TEST_PASSWORD } from "./seed";

export const DEMO_DOCS = [
  { id: "doc-electricity", title: "Electricity bill", sender: "City Power", date: "2026-03-01", labels: ["Finance"] },
  { id: "doc-rent", title: "Rent receipt", sender: "Landlord", date: "2026-02-01", labels: ["Housing"] },
] as const;

/** Install routes, seed vault/settings/docs, unlock, wait for the list. */
export async function openUnlockedApp(page: Page, docs = DEMO_DOCS): Promise<FakeBucket> {
  const bucket = new FakeBucket();
  bucket.seedMeta([...docs]);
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
  await expect(page.getByRole("listitem").filter({ hasText: docs[0].title })).toBeVisible({ timeout: 20_000 });
  return bucket;
}

export async function openDoc(page: Page, title: string) {
  await page.getByRole("listitem").filter({ hasText: title }).click();
  await expect(page.getByTestId("doc-pane")).toBeVisible();
  await expect(page.getByTestId("doc-pane").getByRole("heading", { level: 1 })).toContainText(title);
}
