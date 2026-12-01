import { test, expect } from "@playwright/test";
import { openUnlockedApp } from "./helpers/session";

test.describe("list filters and refresh", () => {
  test("filters by label from the sidebar", async ({ page }) => {
    await openUnlockedApp(page);

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /Finance/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toHaveCount(0);

    await page.getByRole("button", { name: /Clear all/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toBeVisible();
  });

  test("refresh reloads documents from the bucket", async ({ page }) => {
    const bucket = await openUnlockedApp(page);
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible();

    bucket.seedMeta([
      { id: "doc-electricity", title: "Electricity bill", sender: "City Power", date: "2026-03-01", labels: ["Finance"] },
      { id: "doc-rent", title: "Rent receipt", sender: "Landlord", date: "2026-02-01", labels: ["Housing"] },
      { id: "doc-tax", title: "Tax notice", sender: "Revenue Office", date: "2026-01-10", labels: ["Finance"] },
    ]);

    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Tax notice" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Revenue Office")).toBeVisible();
  });
});
