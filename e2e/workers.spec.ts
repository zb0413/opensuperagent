import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.locator('a.nav-item[href="#workers"]').click();
  await expect(page.locator(".workers-layout")).toBeVisible();
});

test("shows teams on the left and every worker on the right by default", async ({
  page,
}) => {
  await expect(page.locator(".workers-layout .team-rail")).toBeVisible();
  await expect(page.locator(".workers-layout .workers-content")).toBeVisible();
  await expect(page.locator(".team-item")).toHaveCount(3);
  await expect(page.locator(".team-item.active")).toContainText("All workers");
  await expect(page.locator(".worker-card")).toHaveCount(3);
  await expect(page.locator(".worker-card h2")).toHaveText([
    "backend",
    "qa",
    "docs",
  ]);
});

test("filters workers when a team is selected", async ({ page }) => {
  await page.locator(".team-item", { hasText: "developer" }).click();

  await expect(page.locator(".team-item.active")).toContainText("developer");
  await expect(page.locator(".worker-card h2")).toHaveText(["backend", "qa"]);
  await expect(page.locator(".worker-card")).toHaveCount(2);
});

test("shows only unassigned workers", async ({ page }) => {
  await page.locator(".team-item", { hasText: "Unassigned" }).click();

  await expect(page.locator(".team-item.active")).toContainText("Unassigned");
  await expect(page.locator(".worker-card")).toHaveCount(1);
  await expect(page.locator(".worker-card h2")).toHaveText("docs");
});

test("opens the worker detail from the filtered list", async ({ page }) => {
  await page.locator(".team-item", { hasText: "Unassigned" }).click();
  await page.locator(".worker-card").click();

  await expect(page.locator(".detail-panel")).toContainText("docs");
  await expect(page.locator(".detail-panel")).toContainText(
    "Documentation writer",
  );
});
