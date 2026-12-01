import { it } from "node:test";
import assert from "node:assert/strict";
import { temporaryApp } from "./helpers/harness.js";

const scheduleInput = {
  name: "Quarter-hour health check",
  prompt: "Inspect open pull requests and summarize risks",
  rule: {
    mode: "cron" as const,
    timeZone: "UTC",
    cron: "*/15 * * * *",
  },
};

it("manages schedules and aggregates day and week calendar counts", async () => {
  const h = await temporaryApp();
  await h.api.start();
  const request = (path: string, method = "GET", body?: unknown) =>
    fetch(h.api.url + path, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    const created = await request("/api/schedules", "POST", scheduleInput);
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as {
      schedule: { id: string; name: string; enabled: boolean };
    };
    const id = createdBody.schedule.id;
    assert.equal(createdBody.schedule.enabled, true);

    const listed = await request("/api/schedules");
    const listBody = (await listed.json()) as {
      schedules: { id: string; name: string }[];
    };
    assert.equal(listBody.schedules.length, 1);
    assert.equal(listBody.schedules[0]!.name, scheduleInput.name);

    const preview = await request("/api/schedules/preview", "POST", {
      rule: scheduleInput.rule,
    });
    assert.equal(preview.status, 200);
    const previewBody = (await preview.json()) as { times: string[] };
    assert.equal(previewBody.times.length, 5);

    const day = await request(
      "/api/calendar?view=day&date=2026-12-02&timeZone=UTC",
    );
    assert.equal(day.status, 200);
    const dayBody = (await day.json()) as {
      occurrences: { status: string }[];
    };
    assert.equal(dayBody.occurrences.length, 96);
    assert.ok(dayBody.occurrences.every((item) => item.status === "pending"));

    const first = await h.app.store.scheduleOccurrences.reserve({
      scheduleId: id,
      scheduledAt: "2026-12-02T00:00:00.000Z",
    });
    const second = await h.app.store.scheduleOccurrences.reserve({
      scheduleId: id,
      scheduledAt: "2026-12-02T00:15:00.000Z",
    });
    await h.app.store.scheduleOccurrences.finish(first!.id, "success");
    await h.app.store.scheduleOccurrences.finish(second!.id, "failed", "task failed");

    const week = await request(
      "/api/calendar?view=week&date=2026-12-02&timeZone=UTC",
    );
    assert.equal(week.status, 200);
    const weekBody = (await week.json()) as {
      days: { date: string; success: number; failed: number; planned: number }[];
    };
    assert.equal(weekBody.days.length, 7);
    const target = weekBody.days.find((day) => day.date === "2026-12-02")!;
    assert.equal(target.planned, 96);
    assert.equal(target.success, 1);
    assert.equal(target.failed, 1);

    const updated = await request(
      `/api/schedules/${id}`,
      "PUT",
      { name: "Renamed health check", enabled: false },
    );
    assert.equal(updated.status, 200);
    const updatedBody = (await updated.json()) as {
      schedule: { name: string; enabled: boolean };
    };
    assert.equal(updatedBody.schedule.name, "Renamed health check");
    assert.equal(updatedBody.schedule.enabled, false);

    const enabled = await request(`/api/schedules/${id}/enable`, "POST", {
      enabled: true,
    });
    assert.equal(enabled.status, 200);

    const removed = await request(`/api/schedules/${id}`, "DELETE");
    assert.equal(removed.status, 200);
    const afterDelete = await request("/api/schedules");
    const afterBody = (await afterDelete.json()) as { schedules: unknown[] };
    assert.equal(afterBody.schedules.length, 0);

    const history = await request(
      "/api/calendar?view=day&date=2026-12-02&timeZone=UTC",
    );
    const historyBody = (await history.json()) as {
      occurrences: { status: string; error: string | null }[];
    };
    assert.equal(historyBody.occurrences.length, 2, "archived runs remain visible");
    assert.ok(
      historyBody.occurrences.some((item) => item.status === "failed" && item.error),
    );
  } finally {
    await h.close();
  }
});
