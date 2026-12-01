import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  expandOccurrences,
  nextRunAt,
  normalizeRule,
} from "../src/scheduler/schedule-rules.js";

describe("schedule rules", () => {
  it("expands cron rules and form rules into the same UTC timeline", () => {
    const cron = normalizeRule({
      mode: "cron",
      timeZone: "UTC",
      cron: "*/15 * * * *",
    });
    const form = normalizeRule({
      mode: "form",
      timeZone: "UTC",
      form: { kind: "interval", everyMinutes: 15 },
    });
    const from = "2026-12-02T00:00:00.000Z";
    const to = "2026-12-02T23:59:59.999Z";
    const cronTimes = expandOccurrences(cron, from, to);
    assert.equal(cronTimes.length, 96);
    assert.deepEqual(expandOccurrences(form, from, to), cronTimes);
    assert.equal(nextRunAt(cron, from), "2026-12-02T00:15:00.000Z");
  });

  it("interprets wall-clock times in the configured IANA time zone", () => {
    const rule = normalizeRule({
      mode: "form",
      timeZone: "Asia/Shanghai",
      form: { kind: "daily", atTime: "09:00" },
    });
    assert.deepEqual(
      expandOccurrences(rule, "2026-12-02T00:00:00.000Z", "2026-12-03T00:00:00.000Z"),
      ["2026-12-02T01:00:00.000Z"],
    );
  });

  it("expands selected weekdays only", () => {
    const rule = normalizeRule({
      mode: "form",
      timeZone: "UTC",
      form: { kind: "weekly", atTime: "08:30", weekdays: [6, 0, 0] },
    });
    assert.deepEqual(rule.form?.weekdays, [0, 6]);
    const times = expandOccurrences(
      rule,
      "2026-12-06T00:00:00.000Z",
      "2026-12-13T23:59:59.999Z",
    );
    assert.deepEqual(times, [
      "2026-12-06T08:30:00.000Z",
      "2026-12-12T08:30:00.000Z",
      "2026-12-13T08:30:00.000Z",
    ]);
  });

  it("rejects invalid cron, time zones and form values", () => {
    assert.throws(() =>
      normalizeRule({ mode: "cron", timeZone: "UTC", cron: "* * * *" }),
    );
    assert.throws(() =>
      normalizeRule({ mode: "cron", timeZone: "Mars/Olympus", cron: "* * * * *" }),
    );
    assert.throws(() =>
      normalizeRule({
        mode: "form",
        timeZone: "UTC",
        form: { kind: "interval", everyMinutes: 90 },
      }),
    );
    assert.throws(() =>
      normalizeRule({
        mode: "form",
        timeZone: "UTC",
        form: { kind: "weekly", atTime: "09:00", weekdays: [] },
      }),
    );
  });
});
