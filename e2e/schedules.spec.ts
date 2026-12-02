import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

async function openSchedules(page: Page) {
  await page.goto("/#schedules");
  await expect(
    page.getByRole("heading", { level: 1, name: "Run work on your schedule." }),
  ).toBeVisible();
}

function scheduleRows(page: Page) {
  return page.locator(".schedule-table .schedule-row:not(.schedule-row-head)");
}

test("creates a daily schedule from the form rule", async ({ page }) => {
  await openSchedules(page);
  await page.getByRole("button", { name: "New scheduled task" }).first().click();

  const dialog = page.locator(".schedule-editor-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await expect(dialog.getByLabel("Task description")).toBeVisible();
  await expect(dialog.getByLabel("Time zone")).toBeVisible();
  await expect(dialog.locator(".tab-bar.compact").first().getByRole("button", { name: "Form" })).toHaveClass(/active/);
  await expect(dialog.getByLabel("Time of day")).toHaveValue("09:00");
  await expect(dialog.locator(".preview-list time")).toHaveCount(5);

  await dialog.getByLabel("Name").fill("Standup reminder");
  await dialog.getByLabel("Task description").fill("Post the daily standup summary");
  await dialog.getByLabel("Time zone").fill("UTC");
  await dialog.getByLabel("Time of day").fill("06:30");

  const request = page.waitForRequest(
    (req) =>
      req.url().endsWith("/api/schedules") &&
      req.method() === "POST" &&
      !!req.postData(),
  );
  await dialog.getByRole("button", { name: "Save schedule" }).click();

  const submitted = await request;
  expect(submitted.postDataJSON()).toEqual({
    name: "Standup reminder",
    prompt: "Post the daily standup summary",
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "daily", atTime: "06:30" },
    },
  });
  await expect(page.locator(".toast")).toContainText("Scheduled task created");
  await expect(scheduleRows(page).filter({ hasText: "Standup reminder" })).toBeVisible();
});

test("requires a name and description before saving", async ({ page }) => {
  await openSchedules(page);
  await page.getByRole("button", { name: "New scheduled task" }).first().click();

  let createRequests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/schedules") && request.method() === "POST") {
      createRequests += 1;
    }
  });

  const dialog = page.locator(".schedule-editor-dialog");
  await dialog.getByRole("button", { name: "Save schedule" }).click();

  await expect(page.locator(".toast")).toContainText(
    "Name and task description are required.",
  );
  expect(createRequests).toBe(0);
  await expect(dialog).toBeVisible();
});

test("submits weekly and interval form rules", async ({ page }) => {
  await openSchedules(page);
  await page.getByRole("button", { name: "New scheduled task" }).first().click();
  const dialog = page.locator(".schedule-editor-dialog");

  await dialog.getByLabel("Name").fill("Weekly recap");
  await dialog.getByLabel("Task description").fill("Summarize the week");
  await dialog.getByLabel("Time zone").fill("UTC");
  await dialog.getByRole("button", { name: "Weekly" }).click();
  await expect(dialog.locator(".weekday-picker button.active")).toHaveText(["Mon"]);
  await dialog.locator(".weekday-picker").getByRole("button", { name: "Tue" }).click();
  await dialog.locator(".weekday-picker").getByRole("button", { name: "Thu" }).click();
  await expect(dialog.locator(".weekday-picker button.active")).toHaveText([
    "Mon",
    "Tue",
    "Thu",
  ]);

  const weeklyRequest = page.waitForRequest(
    (req) => req.url().endsWith("/api/schedules") && req.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Save schedule" }).click();
  expect((await weeklyRequest).postDataJSON()).toEqual({
    name: "Weekly recap",
    prompt: "Summarize the week",
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "weekly", atTime: "09:00", weekdays: [1, 2, 4] },
    },
  });

  await page.getByRole("button", { name: "New scheduled task" }).first().click();
  const intervalDialog = page.locator(".schedule-editor-dialog");
  await intervalDialog.getByLabel("Name").fill("Polling cleanup");
  await intervalDialog.getByLabel("Task description").fill("Remove stale files");
  await intervalDialog.getByLabel("Time zone").fill("UTC");
  await intervalDialog.getByRole("button", { name: "Every N minutes" }).click();
  const minutes = intervalDialog.getByLabel("Minutes between runs (1–59)");
  await expect(minutes).toHaveValue("15");
  await minutes.fill("20");

  const intervalRequest = page.waitForRequest(
    (req) => req.url().endsWith("/api/schedules") && req.method() === "POST",
  );
  await intervalDialog.getByRole("button", { name: "Save schedule" }).click();
  expect((await intervalRequest).postDataJSON()).toEqual({
    name: "Polling cleanup",
    prompt: "Remove stale files",
    rule: {
      mode: "form",
      timeZone: "UTC",
      form: { kind: "interval", everyMinutes: 20 },
    },
  });
});

test("previews and creates a cron schedule", async ({ page }) => {
  await openSchedules(page);
  await page.getByRole("button", { name: "New scheduled task" }).first().click();
  const dialog = page.locator(".schedule-editor-dialog");

  await dialog.getByLabel("Name").fill("Cron cleanup");
  await dialog.getByLabel("Task description").fill("Run nightly cleanup");
  await dialog.getByLabel("Time zone").fill("UTC");
  await dialog.getByRole("button", { name: "Cron" }).click();
  const expression = dialog.getByLabel("Cron expression");
  await expect(expression).toHaveValue("*/15 * * * *");
  await expression.fill("0 9 * * 1-5");

  const previewRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/preview" &&
      req.method() === "POST",
  );
  await expect(dialog.locator(".preview-list time")).toHaveCount(5);
  const preview = await previewRequest;
  expect(preview.postDataJSON()).toEqual({
    rule: { mode: "cron", timeZone: "UTC", cron: "0 9 * * 1-5" },
  });

  const createRequest = page.waitForRequest(
    (req) => req.url().endsWith("/api/schedules") && req.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Save schedule" }).click();
  expect((await createRequest).postDataJSON()).toEqual({
    name: "Cron cleanup",
    prompt: "Run nightly cleanup",
    rule: { mode: "cron", timeZone: "UTC", cron: "0 9 * * 1-5" },
  });
  await expect(
    scheduleRows(page).filter({ hasText: "Cron cleanup" }).locator(".subtle-tag"),
  ).toContainText("Cron 0 9 * * 1-5");
});

test("filters schedules and persists the enabled state", async ({ page }) => {
  await openSchedules(page);
  await expect(scheduleRows(page)).toHaveCount(4);

  const search = page.getByPlaceholder("Search scheduled tasks");
  await search.fill("cleanup");
  await expect(scheduleRows(page)).toHaveCount(1);
  await expect(scheduleRows(page)).toContainText("Nightly cleanup");
  await search.fill("no match");
  await expect(page.getByText("No matching schedules")).toBeVisible();
  await search.fill("");

  await page.getByLabel("Filter by status").selectOption("disabled");
  await expect(scheduleRows(page)).toHaveCount(1);
  await expect(scheduleRows(page)).toContainText("Paused archive");
  await page.getByLabel("Filter by status").selectOption("enabled");
  await expect(scheduleRows(page)).toHaveCount(3);
  await page.getByLabel("Filter by status").selectOption("all");

  await page.getByLabel("Filter by rule type").selectOption("cron");
  await expect(scheduleRows(page)).toHaveCount(1);
  await expect(scheduleRows(page)).toContainText("Nightly cleanup");
  await page.getByLabel("Filter by rule type").selectOption("all");

  const toggle = page.getByRole("switch", { name: "Toggle Daily health check" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const request = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/schedule-e2e-0001/enable" &&
      req.method() === "POST",
  );
  await toggle.click();
  expect((await request).postDataJSON()).toEqual({ enabled: false });
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  await page.reload();
  await expect(page.getByRole("switch", { name: "Toggle Daily health check" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});

test("edits and deletes a schedule", async ({ page }) => {
  await openSchedules(page);
  const row = scheduleRows(page).filter({ hasText: "Weekly summary" });
  await row.getByRole("button", { name: "Edit" }).click();

  const dialog = page.locator(".schedule-editor-dialog");
  await expect(dialog.getByLabel("Name")).toHaveValue("Weekly summary");
  await dialog.getByLabel("Name").fill("Weekly recap");

  const updateRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/schedule-e2e-0002" &&
      req.method() === "PUT",
  );
  await dialog.getByRole("button", { name: "Save changes" }).click();
  expect((await updateRequest).postDataJSON()).toMatchObject({ name: "Weekly recap" });
  await expect(page.locator(".toast")).toContainText("Scheduled task updated");

  const renamed = scheduleRows(page).filter({ hasText: "Weekly recap" });
  await expect(renamed).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  const deleteRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/schedule-e2e-0002" &&
      req.method() === "DELETE",
  );
  await renamed.getByRole("button", { name: "Delete" }).click();
  expect((await deleteRequest).method()).toBe("DELETE");
  await expect(scheduleRows(page)).toHaveCount(3);
  await expect(page.locator(".toast")).toContainText("Scheduled task deleted");
});

function calendarItem(page: Page, scheduledAt: string) {
  const clock = new Date(scheduledAt).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return page.locator(".calendar-item").filter({
    has: page.locator(".calendar-time b", { hasText: clock }),
  });
}

test("dispatches a scheduled run once and tracks its execution state", async ({
  page,
  mockApi,
}) => {
  await openSchedules(page);
  const row = scheduleRows(page).filter({ hasText: "Nightly cleanup" });

  const runRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/schedule-e2e-0003/run" &&
      req.method() === "POST",
  );
  await row.getByRole("button", { name: "Run now" }).click();
  const runResponse = await (await runRequest).response();
  expect(runResponse).not.toBeNull();
  const result = (await runResponse!.json()) as {
    occurrenceId: string;
    scheduledAt: string;
    triggerId: string;
  };
  expect(result.occurrenceId).toEqual(expect.any(String));
  expect(result.triggerId).toEqual(expect.any(String));
  await expect(page.locator(".toast")).toContainText("Task triggered");

  const stored = () =>
    mockApi.schedules
      .occurrences()
      .filter(
        (item) =>
          item.scheduleId === "schedule-e2e-0003" &&
          item.scheduledAt === result.scheduledAt,
      );
  expect(stored()).toHaveLength(1);

  const triggeredTask = mockApi.chat
    .listTasks()
    .find((task) => task.originTriggerId === result.triggerId);
  expect(triggeredTask).toBeDefined();
  expect(mockApi.chat.flow(triggeredTask!.id)?.origin?.externalId).toBe(
    result.triggerId,
  );

  const duplicateRequest = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/schedules/schedule-e2e-0003/run" &&
      req.method() === "POST",
  );
  await row.getByRole("button", { name: "Run now" }).click();
  const duplicateResponse = await (await duplicateRequest).response();
  const duplicate = (await duplicateResponse!.json()) as {
    occurrenceId: string;
  };
  expect(duplicate.occurrenceId).toBe(result.occurrenceId);
  expect(stored()).toHaveLength(1);

  mockApi.schedules.setStatus(result.occurrenceId, "pending");
  await page.goto("/#calendar");
  await expect(
    page.getByRole("heading", { level: 1, name: "Every run, on the calendar." }),
  ).toBeVisible();
  const item = calendarItem(page, result.scheduledAt);
  await expect(item).toHaveCount(1);
  await expect(item.locator(".status-pill")).toHaveText("Scheduled");

  mockApi.schedules.setStatus(result.occurrenceId, "running");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(item.locator(".status-pill")).toHaveText("Running");

  mockApi.schedules.setStatus(result.occurrenceId, "success");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(item.locator(".status-pill")).toHaveText("Succeeded");
  await item.getByRole("button", { name: "Open task" }).click();
  await expect(page.locator(".detail-panel")).toContainText(
    "Clean temporary artifacts",
  );
});

test("shows every execution status and keeps results after a reload", async ({
  page,
}) => {
  await openSchedules(page);
  await expect(
    page.locator(".stat-card").filter({ hasText: "Succeeded today" }).locator("strong"),
  ).toHaveText("1");

  await page.goto("/#calendar");
  await expect(
    page.getByRole("heading", { level: 1, name: "Every run, on the calendar." }),
  ).toBeVisible();
  await expect(page.locator(".calendar-item")).toHaveCount(5);
  await expect(page.locator(".status-pill.pending")).toHaveText("Scheduled");
  await expect(page.locator(".status-pill.running")).toHaveText("Running");
  await expect(page.locator(".status-pill.success")).toHaveText("Succeeded");
  await expect(page.locator(".status-pill.failed")).toHaveText("Failed");
  await expect(page.locator(".status-pill.skipped")).toHaveText("Skipped");
  await expect(page.locator(".calendar-error")).toContainText("Worker timed out");
  await expect(
    page
      .locator(".calendar-item")
      .filter({ hasText: "Weekly summary" })
      .getByText("Not started"),
  ).toBeVisible();

  const date = await page.locator(".calendar-time span").first().textContent();
  await page.getByRole("button", { name: "Week" }).click();
  await expect(page.locator(".calendar-week-cell")).toHaveCount(7);
  const todayCell = page
    .locator(".calendar-week-cell")
    .filter({ hasText: (date ?? "").slice(5) });
  await expect(todayCell.locator(".calendar-chip")).toHaveText("1/1/5");
  await page.getByRole("button", { name: "Day", exact: true }).click();

  const successItems = page
    .locator(".calendar-item")
    .filter({ has: page.locator(".status-pill.success") });
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Every run, on the calendar." }),
  ).toBeVisible();
  await expect(page.locator(".calendar-item")).toHaveCount(5);
  await expect(successItems).toContainText("Daily health check");
  await expect(page.locator(".calendar-error")).toContainText("Worker timed out");
  await successItems.getByRole("button", { name: "Open task" }).click();
  await expect(page.locator(".detail-panel")).toContainText(
    "Refactor the login service",
  );
});
