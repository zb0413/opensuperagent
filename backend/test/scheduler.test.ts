import { it } from "node:test";
import assert from "node:assert/strict";
import { temporaryStore } from "./helpers/harness.js";
import { Scheduler } from "../src/scheduler/index.js";
import type { IngressResult } from "../src/ingress/index.js";
import type { Trigger, WorkerDefinitionSpec } from "../src/types.js";

function fakeResult(id: string): IngressResult {
  const trigger: Trigger = {
    id,
    source: "console",
    externalId: id,
    threadId: null,
    actorId: "schedule",
    payloadRef: "payload.json",
    preview: "test",
    status: "routed",
    createdAt: new Date().toISOString(),
  };
  return {
    trigger,
    duplicate: false,
    decision: null,
    inboxItemId: null,
    inboxItemIds: [],
  };
}

const definition: WorkerDefinitionSpec = {
  id: "worker-test",
  description: "Test worker",
  systemPrompt: "Test worker",
  model: "test-model",
  tools: [],
  skills: [],
};

it("fires a due occurrence once and reconciles its task result", async () => {
  const h = await temporaryStore();
  try {
    const schedule = await h.store.schedules.insert({
      name: "Morning check",
      prompt: "Check the repository health",
      rule: {
        mode: "cron",
        timeZone: "UTC",
        cron: "0 9 * * *",
      },
    });
    const submitted: string[] = [];
    const scheduler = new Scheduler(h.store, async (input) => {
      submitted.push(input.scheduledAt);
      return fakeResult(`trig_${submitted.length}`);
    });
    const now = new Date("2026-12-02T09:00:30.000Z");
    const scheduledAt = "2026-12-02T09:00:00.000Z";

    await scheduler.tick(now);
    assert.deepEqual(submitted, [scheduledAt]);
    const occurrence = await h.store.scheduleOccurrences.getByKey(
      schedule.id,
      scheduledAt,
    );
    assert.equal(occurrence?.status, "running");
    assert.equal(occurrence?.triggerId, "trig_1");

    await scheduler.tick(now);
    assert.equal(submitted.length, 1, "same scheduled time must not fire twice");

    const trigger = await h.store.triggers.insert({
      source: "console",
      externalId: "scheduled-task-trigger",
      threadId: null,
      actorId: "schedule",
      payloadRef: "payload.json",
      preview: "Check the repository health",
      status: "routed",
    });
    const task = await h.store.tasks.insert({
      ownerId: "owner",
      objective: "Check the repository health",
      definition,
      originTriggerId: trigger.id,
      workspacePath: "pending",
      status: "completed",
      result: { outcome: "ok", notice: "", summary: "Repository is healthy" },
    });
    await h.store.inbox.insertOrGet({ target: task.id, triggerId: trigger.id });
    await h.store.scheduleOccurrences.attachTask(occurrence!.id, trigger.id, task.id);

    await scheduler.tick(now);
    const updated = await h.store.scheduleOccurrences.getByKey(
      schedule.id,
      scheduledAt,
    );
    assert.equal(updated?.status, "success");
    assert.equal(updated?.taskId, task.id);
  } finally {
    await h.close();
  }
});
