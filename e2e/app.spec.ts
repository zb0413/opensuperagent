import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Make collaboration traceable.",
    }),
  ).toBeVisible();
});

test("renders the workspace overview from API data", async ({ page }) => {
  await expect(page.locator(".stats-strip .stat")).toHaveCount(4);
  await expect(page.locator(".component-card")).toHaveCount(3);
  await expect(page.locator(".component-card").first()).toContainText(
    "Watchdog",
  );
  await expect(page.locator(".task-row")).toContainText(
    "Refactor the login service",
  );
  await expect(page.locator(".flow-panel .react-flow")).toBeVisible();
});

test("navigates to task runs, filters them and opens task details", async ({
  page,
}) => {
  await page.locator('a.nav-item[href="#tasks"]').click();

  await expect(page).toHaveURL(/#tasks$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Every goal, moving forward." }),
  ).toBeVisible();

  await page.getByRole("textbox", { name: "Search tasks" }).fill("no match");
  await expect(page.locator(".task-row")).toHaveCount(0);
  await expect(page.getByText("No matching tasks")).toBeVisible();

  await page.getByRole("textbox", { name: "Search tasks" }).fill("Refactor");
  await expect(page.locator(".task-row")).toHaveCount(1);
  await page.locator(".task-row").click();

  await expect(page.locator(".detail-panel")).toContainText(
    "Refactor the login service",
  );
  await page
    .locator(".detail-panel")
    .getByRole("button", { name: "Close" })
    .click();
  await expect(page.locator(".detail-panel")).toHaveCount(0);
});

test("finds a task through the command palette", async ({ page }) => {
  await page.keyboard.press("Control+k");

  const dialog = page.getByRole("dialog", { name: "Search workspace" });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Search workspace" })
    .fill("Refactor");
  await dialog
    .getByRole("button")
    .filter({ hasText: "Refactor the login service" })
    .click();

  await expect(page.locator(".detail-panel")).toContainText(
    "Refactor the login service",
  );
});

test("queues a new goal through the New goal dialog", async ({ page }) => {
  await page.getByRole("button", { name: "New goal" }).first().click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Task goal" }).fill("Write e2e tests");

  const request = page.waitForRequest(
    (req) => req.url().endsWith("/api/tasks") && req.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Submit goal" }).click();

  const submitted = await request;
  expect(submitted.postDataJSON()).toEqual({ text: "Write e2e tests" });
  await expect(page.locator(".toast")).toContainText("Request queued");
  await expect(
    page.locator(".task-row").filter({ hasText: "Write e2e tests" }),
  ).toHaveCount(1);
});

test("sends the working directory with a new goal", async ({ page }) => {
  await page.getByRole("button", { name: "New goal" }).first().click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Task goal" })
    .fill("Ship the fix");
  await dialog
    .getByRole("textbox", { name: "Working directory (optional)" })
    .fill("/tmp/demo-project");

  const request = page.waitForRequest(
    (req) => req.url().endsWith("/api/tasks") && req.method() === "POST",
  );
  await dialog.getByRole("button", { name: "Submit goal" }).click();

  const submitted = await request;
  expect(submitted.postDataJSON()).toEqual({
    text: "Ship the fix",
    workingDir: "/tmp/demo-project",
  });
  await expect(page.locator(".toast")).toContainText("Request queued");
});

test("searches tasks on the server and shows pagination controls", async ({
  page,
}) => {
  await page.locator('a.nav-item[href="#tasks"]').click();
  const request = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname === "/api/tasks" &&
      new URL(req.url()).searchParams.get("q") === "Refactor",
  );
  await page.getByRole("textbox", { name: "Search tasks" }).fill("Refactor");
  await request;
  await expect(page.locator(".task-row")).toHaveCount(1);
  await expect(page.locator(".list-footer .pagination")).toBeVisible();
  await expect(page.locator(".list-footer .pagination")).toContainText(
    "Page 1 of 1",
  );
  await expect(
    page.getByRole("combobox", { name: "Tasks per page" }),
  ).toBeVisible();
});

test("shows upstream and downstream tasks inside task details", async ({
  page,
}) => {
  await page.locator('a.nav-item[href="#tasks"]').click();
  await page.locator(".task-row").first().click();
  await page
    .locator(".detail-panel")
    .getByRole("button", { name: "Graph" })
    .click();
  await expect(page.locator(".detail-panel .graph-node")).toHaveCount(3);
  await expect(page.locator(".detail-panel .detail-graph-header")).toBeVisible();
});

test("shows all task relations and focuses upstream/downstream tasks", async ({
  page,
}) => {
  await page.locator('a.nav-item[href="#taskGraph"]').click();
  await expect(page).toHaveURL(/#taskGraph$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Task relation graph" }),
  ).toBeVisible();
  await expect(page.locator(".graph-node")).toHaveCount(4);

  const middle = page
    .locator(".graph-node")
    .filter({ hasText: "Implement the service" });
  await middle.locator(".graph-node-focus").click();
  await expect(page).toHaveURL(/#taskGraph\/task-e2e-0101$/);
  await expect(page.locator(".graph-node")).toHaveCount(3);
  await expect(page.locator(".graph-focus-banner")).toBeVisible();

  await page
    .locator(".graph-node")
    .filter({ hasText: "Gather requirements" })
    .locator(".graph-node-button")
    .click();
  await expect(page.locator(".detail-panel")).toBeVisible();
});
