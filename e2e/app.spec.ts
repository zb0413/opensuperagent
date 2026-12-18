import { expect, overviewFixture, test } from "./fixtures";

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
  await expect(page.locator(".component-card")).toHaveCount(6);
  await expect(page.locator(".component-card").first()).toContainText(
    "Watchdog",
  );
  await expect(page.locator(".task-row")).toContainText(
    "Refactor the login service",
  );
  await expect(page.locator(".flow-panel .react-flow")).toBeVisible();
  await expect(page.locator(".inbox-overview-panel")).toContainText("Inbox");
  await expect(page.locator(".inbox-overview-list .message-row")).toHaveCount(2);
  await expect(page.locator(".inbox-overview-list")).toContainText(
    "Review pull request #42",
  );
});

test("overview renders without inbox data from an older backend", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/overview", (route) =>
    route.fulfill({ json: { ...overviewFixture, inbox: undefined } }),
  );
  await page.reload();

  await expect(page.locator(".inbox-overview-panel")).toContainText(
    "No inbox messages yet",
  );
  await expect(page.locator(".inbox-overview-list .message-row")).toHaveCount(0);
  expect(errors).toEqual([]);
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

test("shows tool calls and results in the task detail event log", async ({
  page,
}) => {
  await page.locator('a.nav-item[href="#tasks"]').click();
  await page.locator(".task-row").click();

  const panel = page.locator(".detail-panel");
  await panel.getByRole("button", { name: "Event log" }).click();

  const toolRow = panel.locator(".event-tool-row");
  await expect(toolRow).toHaveCount(1);
  await expect(toolRow).toContainText("read_file");
  await expect(toolRow).toContainText("src/auth/login.ts");
  await expect(toolRow).toContainText("export async function login() {}");
  await expect(toolRow).toContainText("Succeeded");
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
  ).toHaveCount(0);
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

test("opens runtime component messages with search and keeps handoff off connections", async ({
  page,
}) => {
  const routerCard = page
    .locator(".component-card")
    .filter({ hasText: "Router" });
  await expect(routerCard).toContainText("pending");
  await expect(routerCard).toContainText("processed");
  await routerCard.click();

  const routerDialog = page.getByRole("dialog", { name: "Router messages" });
  await expect(routerDialog).toBeVisible();
  await expect(routerDialog.locator(".message-list")).toContainText(
    "Route this request",
  );
  await expect(routerDialog.locator(".message-list")).toContainText(
    "Forwarded to Worker backend",
  );
  const searchRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname === "/api/messages" &&
      url.searchParams.get("source") === "router" &&
      url.searchParams.get("query") === "route this"
    );
  });
  await routerDialog
    .getByRole("textbox", { name: "Search router messages" })
    .fill("route this");
  await searchRequest;
  await expect(routerDialog.locator(".message-list")).toContainText(
    "Route this request",
  );
  await routerDialog.getByRole("button", { name: "Close" }).click();

  await page
    .locator(".component-card")
    .filter({ hasText: "Handoff" })
    .click();
  const handoffDialog = page.getByRole("dialog", { name: "Handoff messages" });
  await expect(handoffDialog.locator(".message-list")).toContainText(
    "Handoff to coder",
  );
  await handoffDialog.getByRole("button", { name: "Close" }).click();

  await page
    .locator(".component-card")
    .filter({ hasText: "Delivery" })
    .click();
  const deliveryDialog = page.getByRole("dialog", { name: "Delivery messages" });
  await expect(deliveryDialog.locator(".message-list")).toContainText("Sent");
  await deliveryDialog.getByRole("button", { name: "Close" }).click();

  await page.locator('a.nav-item[href="#connections"]').click();
  await expect(page.locator(".connection-card")).toHaveCount(1);
  await expect(page.locator(".connection-card")).toContainText("Console");
  await expect(page.locator(".message-tabs")).not.toContainText("Handoff");
  await expect(page.locator(".message-list")).not.toContainText(
    "Handoff to coder",
  );
});
