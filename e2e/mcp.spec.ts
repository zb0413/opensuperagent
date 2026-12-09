import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("lists MCP servers and methods on the dedicated page", async ({ page }) => {
  await page.locator('a.nav-item[href="#mcp"]').click();
  await expect(page).toHaveURL(/#mcp$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "MCP configuration." }),
  ).toBeVisible();
  await expect(page.locator(".mcp-stats .stat")).toHaveCount(3);
  await expect(page.locator(".mcp-server-card")).toHaveCount(1);
  await expect(page.locator(".mcp-server-card")).toContainText("mcp__demo__search");
  await expect(page.locator(".mcp-tool-signature")).toContainText(
    "query: string, limit: number",
  );
  await page.locator(".mcp-tool-schema summary").click();
  await expect(page.locator(".mcp-tool-schema pre")).toContainText('"query"');
});

test("shows the MCP result in the system self-check", async ({ page }) => {
  await page.goto("/#system");
  await page.getByRole("button", { name: "Run self-check" }).click();
  await expect(page.getByText("MCP · demo")).toBeVisible();
  await expect(page.locator(".self-check-item")).toContainText(
    "stdio · 1 tools discovered",
  );
});
