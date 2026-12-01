import { test, expect } from "@playwright/test";
import { openDoc, openUnlockedApp } from "./helpers/session";

test.describe("organize", () => {
  test("pins a document and shows it under Pinned", async ({ page }) => {
    const bucket = await openUnlockedApp(page);
    await openDoc(page, "Rent receipt");

    await page.getByTestId("doc-pin").click();
    await expect(page.getByTestId("doc-pin")).toHaveAttribute("aria-pressed", "true");

    await expect.poll(() => {
      const state = bucket.json("state/user.json");
      return Array.isArray(state?.pinned) && (state.pinned as string[]).includes("doc-rent");
    }).toBe(true);

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /Pinned/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toHaveCount(0);
  });

  test("archives and unarchives from the action bar", async ({ page }) => {
    const bucket = await openUnlockedApp(page);
    await openDoc(page, "Electricity bill");

    await page.getByTestId("doc-archive").click();
    await expect(page.getByRole("status").filter({ hasText: /Archived/ })).toBeVisible();

    await expect.poll(() => {
      const state = bucket.json("state/user.json");
      return Array.isArray(state?.archived) && (state.archived as string[]).includes("doc-electricity");
    }).toBe(true);

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /^🗄️ Archive$|Archive/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible();

    await openDoc(page, "Electricity bill");
    await page.getByTestId("doc-archive").click();
    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /All Documents/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Electricity bill" })).toBeVisible();
  });

  test("moves a document to Trash and restores it", async ({ page }) => {
    const bucket = await openUnlockedApp(page);
    await openDoc(page, "Rent receipt");

    await page.getByTestId("doc-more").click();
    await page.getByRole("button", { name: /Delete/ }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: /^Delete$/ }).click();

    await expect(page.getByTestId("doc-pane")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Documents" }).getByRole("listitem").filter({ hasText: "Rent receipt" })).toHaveCount(0);
    await expect.poll(() => {
      const state = bucket.json("state/user.json");
      return !!(state?.trash as Record<string, unknown> | undefined)?.["doc-rent"];
    }).toBe(true);

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /Trash/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toBeVisible();
    await openDoc(page, "Rent receipt");
    await page.getByRole("button", { name: /Restore/ }).click();

    await page.getByRole("complementary", { name: "Folders" }).getByRole("button", { name: /All Documents/ }).click();
    await expect(page.getByRole("listitem").filter({ hasText: "Rent receipt" })).toBeVisible();
    await expect.poll(() => {
      const state = bucket.json("state/user.json");
      return !(state?.trash as Record<string, unknown> | undefined)?.["doc-rent"];
    }).toBe(true);
  });
});
