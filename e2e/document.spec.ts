import { test, expect } from "@playwright/test";
import { openDoc, openUnlockedApp } from "./helpers/session";

test.describe("document detail", () => {
  test("opens a document, renames it, and closes", async ({ page }) => {
    const bucket = await openUnlockedApp(page);
    await openDoc(page, "Electricity bill");

    await expect(page.getByTestId("doc-pane").getByText("City Power")).toBeVisible();
    await expect(page.getByTestId("doc-pane").getByText(/Sample OCR text for Electricity bill/)).toBeVisible();

    await page.getByRole("button", { name: /Rename “Electricity bill”/ }).click();
    const titleInput = page.getByTestId("doc-pane").locator('input[type="text"]').first();
    await titleInput.fill("Power invoice March");
    await page.getByTestId("doc-edit-save").click();
    await expect(page.getByTestId("doc-pane").getByRole("heading", { level: 1 })).toContainText("Power invoice March");

    await expect.poll(() => bucket.json("meta/doc-electricity.json")?.title).toBe("Power invoice March");

    await page.getByRole("button", { name: /Close the document/ }).click();
    await expect(page.getByTestId("doc-pane")).toHaveCount(0);
    await expect(page).not.toHaveURL(/#/);
    await expect(page.getByRole("listitem").filter({ hasText: "Power invoice March" })).toBeVisible();
  });

  test("navigates between documents with next/previous", async ({ page }) => {
    await openUnlockedApp(page);
    await openDoc(page, "Electricity bill");

    await page.getByRole("button", { name: "Older document" }).click();
    await expect(page.getByTestId("doc-pane").getByRole("heading", { level: 1 })).toContainText("Rent receipt");

    await page.getByRole("button", { name: "Newer document" }).click();
    await expect(page.getByTestId("doc-pane").getByRole("heading", { level: 1 })).toContainText("Electricity bill");
  });
});
