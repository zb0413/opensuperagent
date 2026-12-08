import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openMemories(page: Page) {
  await page.goto("/#memory");
  await expect(
    page.getByRole("heading", { level: 1, name: "Remember what matters." }),
  ).toBeVisible();
}

function memoryRows(page: Page) {
  return page.locator(".memory-table .memory-row:not(.memory-row-head)");
}

test("navigates to memory management from the sidebar", async ({ page }) => {
  await page.goto("/#overview");
  await page.getByRole("link", { name: "Memory" }).click();
  await expect(page).toHaveURL(/#memory$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Remember what matters." }),
  ).toBeVisible();
  await expect(memoryRows(page)).toHaveCount(2);
  await expect(page.locator(".memory-stats .stat")).toHaveCount(3);
});

test("filters memories by keyword and shows an empty state", async ({ page }) => {
  await openMemories(page);
  const search = page.getByPlaceholder("Search key, title or content");
  await search.fill("eu-west");
  await expect(memoryRows(page)).toHaveCount(1);
  await expect(memoryRows(page).first()).toContainText("Deploy target");

  await search.fill("no such memory");
  await expect(
    page.getByRole("heading", { name: "No matching memories" }),
  ).toBeVisible();
});

test("creates a memory and validates required fields", async ({ page }) => {
  await openMemories(page);
  await page.getByRole("button", { name: "New memory" }).first().click();

  const dialog = page.locator(".memory-editor-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save memory" }).click();
  await expect(page.locator(".toast")).toContainText("Key is required.");
  await expect(dialog).toBeVisible();

  await dialog.getByLabel("Key").fill("session-timeout");
  await dialog.getByLabel("Title").fill("Session timeout");
  await dialog.getByLabel("Content").fill("Idle sessions expire after 30 minutes");
  await dialog.getByLabel("Importance (0-10)").fill("7");

  const request = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/memories") &&
      req.method() === "POST" &&
      !!req.postData(),
  );
  await dialog.getByRole("button", { name: "Save memory" }).click();

  const submitted = await request;
  expect(submitted.postDataJSON()).toEqual({
    key: "session-timeout",
    title: "Session timeout",
    content: "Idle sessions expire after 30 minutes",
    importance: 7,
  });
  await expect(page.locator(".toast")).toContainText("Memory created");
  await expect(
    memoryRows(page).filter({ hasText: "Session timeout" }),
  ).toBeVisible();
});

test("edits an existing memory", async ({ page }) => {
  await openMemories(page);
  const row = memoryRows(page).filter({ hasText: "Review style" });
  await row.getByRole("button", { name: "Edit memory" }).click();

  const dialog = page.locator(".memory-editor-dialog");
  await expect(dialog.getByLabel("Key")).toHaveValue("review-style");
  await dialog.getByLabel("Title").fill("Review preferences");
  await dialog.getByLabel("Importance (0-10)").fill("9");

  const request = page.waitForRequest(
    (req) =>
      req.url().includes("/api/memories/memory-e2e-0002") &&
      req.method() === "PUT",
  );
  await dialog.getByRole("button", { name: "Save changes" }).click();

  const submitted = await request;
  expect(submitted.postDataJSON()).toEqual({
    key: "review-style",
    title: "Review preferences",
    content: "Prefer small pull requests with a focused summary",
    importance: 9,
  });
  await expect(page.locator(".toast")).toContainText("Memory updated");
  await expect(
    memoryRows(page).filter({ hasText: "Review preferences" }),
  ).toBeVisible();
});

test("deletes a memory after confirmation", async ({ page }) => {
  await openMemories(page);
  const row = memoryRows(page).filter({ hasText: "Review style" });
  const request = page.waitForRequest(
    (req) =>
      req.url().includes("/api/memories/memory-e2e-0002") &&
      req.method() === "DELETE",
  );
  page.once("dialog", (dialog) => void dialog.accept());
  await row.getByRole("button", { name: "Delete memory" }).click();

  await request;
  await expect(page.locator(".toast")).toContainText("Memory deleted");
  await expect(memoryRows(page)).toHaveCount(1);
});
