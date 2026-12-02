import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openChat(page: Page) {
  await page.goto("/#aichat");
  await expect(
    page.getByRole("heading", { level: 1, name: "AI conversations" }),
  ).toBeVisible();
}

test("creates a new conversation from the composer", async ({ page }) => {
  await openChat(page);
  await expect(page.locator(".aichat-session")).toHaveCount(1);

  await page.getByRole("button", { name: "New conversation" }).click();
  await expect(page.locator(".aichat-thread h2")).toHaveText("New conversation");
  const composer = page.getByRole("textbox", { name: "Send" });
  await expect(composer).toHaveAttribute(
    "placeholder",
    "Describe a new goal for the agent…",
  );

  await composer.fill("Draft a migration plan");
  const createRequest = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/tasks") &&
      req.method() === "POST" &&
      !!req.postData(),
  );
  await composer.press("Enter");
  expect((await createRequest).postDataJSON()).toEqual({
    text: "Draft a migration plan",
  });

  await expect(page.locator(".toast")).toContainText("Conversation created");
  await expect(page.locator(".aichat-session")).toHaveCount(2);
  const selected = page.locator(".aichat-session.selected");
  await expect(selected).toHaveCount(1);
  await expect(selected).toContainText("Draft a migration plan");
  await expect(page.locator(".aichat-thread h2")).toHaveText(
    "Draft a migration plan",
  );
  await expect(page.locator(".aichat-message.user")).toContainText(
    "Draft a migration plan",
  );
});

test("switches conversations, searches history and sends a follow-up", async ({
  page,
  mockApi,
}) => {
  mockApi.chat.createTask("Investigate flaky tests");
  await openChat(page);

  await expect(page.locator(".aichat-session")).toHaveCount(2);
  const current = page
    .locator(".aichat-session")
    .filter({ hasText: "Investigate flaky tests" });
  await expect(current).toHaveClass(/selected/);
  await expect(page.locator(".aichat-thread h2")).toHaveText(
    "Investigate flaky tests",
  );

  const other = page
    .locator(".aichat-session")
    .filter({ hasText: "Refactor the login service" });
  const flowRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/tasks/task-e2e-0001/flow" &&
      req.method() === "GET",
  );
  await other.click();
  await flowRequest;
  await expect(other).toHaveClass(/selected/);
  await expect(current).not.toHaveClass(/selected/);
  await expect(page.locator(".aichat-thread h2")).toHaveText(
    "Refactor the login service",
  );
  await expect(page.locator(".aichat-message.assistant")).toContainText(
    "The refactor plan is ready.",
  );

  const search = page.getByRole("textbox", { name: "Search conversations" });
  await search.fill("Refactor");
  await expect(page.locator(".aichat-session")).toHaveCount(1);
  await search.fill("");
  await expect(page.locator(".aichat-session")).toHaveCount(2);

  const composer = page.getByRole("textbox", { name: "Send" });
  await composer.fill("Please add a regression test");
  const messageRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/tasks/task-e2e-0001/messages" &&
      req.method() === "POST",
  );
  await composer.press("Enter");
  expect((await messageRequest).postDataJSON()).toEqual({
    text: "Please add a regression test",
    steer: false,
  });
  await expect(page.locator(".toast")).toContainText("Message sent");
  await expect
    .poll(
      async () =>
        page
          .locator(".aichat-message.user")
          .filter({ hasText: "Please add a regression test" })
          .count(),
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);
});
