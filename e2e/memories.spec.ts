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

function workspaceItems(page: Page) {
  return page.locator(".memory-workspace-item");
}

async function selectWorkspace(page: Page, label: string) {
  await page.locator(".memory-workspace-item", { hasText: label }).click();
}

test("navigates to memory management from the sidebar", async ({ page }) => {
  await page.goto("/#overview");
  await page.getByRole("link", { name: "Memory" }).click();
  await expect(page).toHaveURL(/#memory$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Remember what matters." }),
  ).toBeVisible();
  await expect(workspaceItems(page)).toHaveCount(2);
  await expect(workspaceItems(page).first()).toHaveClass(/active/);
  await expect(memoryRows(page)).toHaveCount(1);
  await expect(memoryRows(page).first()).toContainText("Deploy target");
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

test("switches workspaces from the sidebar", async ({ page }) => {
  await openMemories(page);
  await expect(memoryRows(page).first()).toContainText("Deploy target");
  await selectWorkspace(page, "second");
  await expect(workspaceItems(page).nth(1)).toHaveClass(/active/);
  await expect(memoryRows(page)).toHaveCount(1);
  await expect(memoryRows(page).first()).toContainText("Review style");
  await expect(memoryRows(page).first()).not.toContainText("Deploy target");
});

test("creates a memory in the selected workspace and validates fields", async ({ page }) => {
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
    workspaceKey: "/workspace/e2e",
  });
  await expect(page.locator(".toast")).toContainText("Memory created");
  await expect(memoryRows(page)).toHaveCount(2);
  await expect(
    memoryRows(page).filter({ hasText: "Session timeout" }),
  ).toBeVisible();
});

test("edits an existing memory in its workspace", async ({ page }) => {
  await openMemories(page);
  await selectWorkspace(page, "second");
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
    workspaceKey: "/workspace/second",
  });
  await expect(page.locator(".toast")).toContainText("Memory updated");
  await expect(
    memoryRows(page).filter({ hasText: "Review preferences" }),
  ).toBeVisible();
});

test("deletes memories and disables creation when no workspace remains", async ({ page }) => {
  await openMemories(page);
  await selectWorkspace(page, "second");
  const request = page.waitForRequest(
    (req) =>
      req.url().includes("/api/memories/memory-e2e-0002") &&
      req.method() === "DELETE",
  );
  page.once("dialog", (dialog) => void dialog.accept());
  await memoryRows(page)
    .filter({ hasText: "Review style" })
    .getByRole("button", { name: "Delete memory" })
    .click();

  const deleted = await request;
  expect(deleted.url()).toContain("workspaceKey=%2Fworkspace%2Fsecond");
  await expect(page.locator(".toast")).toContainText("Memory deleted");
  await expect(workspaceItems(page)).toHaveCount(1);

  page.once("dialog", (dialog) => void dialog.accept());
  await memoryRows(page)
    .filter({ hasText: "Deploy target" })
    .getByRole("button", { name: "Delete memory" })
    .click();
  await expect(workspaceItems(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New memory" }).first()).toBeDisabled();
});
