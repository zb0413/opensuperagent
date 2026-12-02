import { it } from "node:test";
import assert from "node:assert/strict";
import { temporaryApp } from "./helpers/harness.js";
import { currentClient } from "../src/storage/client.js";

it("emits a task-visible event when supervision aborts a timed-out run", async () => {
  const h = await temporaryApp(undefined, (config) => {
    config.supervisor.max_turn_duration_sec = 1;
  });
  try {
    const trigger = (await h.app.submitConsole({ text: "Supervision timeout" })).trigger;
    const taskId = (await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "test",
      toolCallId: "start",
      triggerIds: [trigger.id],
      definition: "coding",
      objective: "Supervision timeout",
    })).taskId;
    const session = await h.app.sessions.ensureSession(taskId);
    const run = await h.app.store.runs.create(session.id);
    await h.app.store.runs.transition(run.id, "pending", "submitted");
    const old = new Date(Date.now() - 120_000).toISOString();
    await currentClient().run.update({
      where: { id: run.id },
      data: { createdAt: old },
    });

    await h.app.supervisor.check();

    assert.equal((await h.app.store.runs.get(run.id))!.status, "aborted");
    const status = (await h.app.store.tasks.get(taskId))!.status;
    assert.ok(!["completed", "failed", "cancelled"].includes(status));
    assert.ok(
      (await h.app.events.list(taskId)).some(
        (event) =>
          event.kind === "error" &&
          event.summary.includes(run.id) &&
          event.summary.includes("任务执行超时"),
      ),
    );
  } finally {
    await h.close();
  }
});
