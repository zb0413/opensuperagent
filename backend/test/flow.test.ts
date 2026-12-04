import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryApp } from "./helpers/harness.js";

describe("fixture flow", () => {
  it("console 鈫?router 鈫?worker 鈫?completed delivery", async () => {
    const h = await temporaryApp();
    const { app } = h;
    try {
      await app.start();
      const submitted = await app.submitConsole({
        text: "fix the flaky login test",
      });
      assert.equal(submitted.duplicate, false);
      assert.equal(submitted.decision?.kind, "router");

      // Drive until task completes (router + worker + delivery)
      for (let i = 0; i < 20; i++) {
        await app.pump();
        const tasks = await app.store.tasks.list();
        if (tasks.some((t) => t.status === "completed")) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const tasks = await app.store.tasks.list();
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0]!.status, "completed");
      assert.ok(tasks[0]!.result?.notice.includes("fix the flaky login test"));

      const objective = join(tasks[0]!.workspacePath, "OBJECTIVE.md");
      assert.ok(existsSync(objective), "OBJECTIVE.md written");
      assert.match(readFileSync(objective, "utf8"), /flaky login/);

      const origin = await app.store.triggers.get(tasks[0]!.originTriggerId);
      assert.ok(origin?.threadId);
      const deliveries = await app.store.deliveries.listByTarget(
        "console",
        origin!.threadId!,
      );
      assert.ok(deliveries.some((d) => d.status === "sent"));

      const journal = await app.events.list(tasks[0]!.id);
      assert.ok(journal.some((e) => e.kind === "tool"));
    } finally {
      await h.close();
    }
  });

  it("requirements task hands off to a coding task with the approved document", async () => {
    const h = await temporaryApp();
    const { app } = h;
    try {
      const trigger = (await app.submitConsole({ text: "collect requirements" })).trigger;
      const { taskId } = await app.routerTools.startTask({
        sessionId: "router",
        runId: "handoff-flow",
        toolCallId: "start-requirements-flow",
        triggerIds: [trigger.id],
        definition: "requirements-analysis",
        objective: "collect requirements",
      });
      const source = (await app.store.tasks.get(taskId))!;
      writeFileSync(
        join(source.workspacePath, "requirements.md"),
        "# Requirements\n- implement the flow handoff\n",
      );
      await app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "completed", {
        outcome: "completed",
        notice: "ready",
        summary: "ready",
        artifacts: ["requirements.md"],
        artifactTypes: ["requirements-document"],
      });

      const result = await app.createHandoffTask({ sourceTaskId: taskId });
      assert.equal(result.created, true);
      assert.equal(result.status, "routed");
      const routed = await app.routerTools.startTask({
        sessionId: "router",
        toolCallId: "flow-handoff-dispatch",
        runId: "flow-handoff-dispatch",
        triggerIds: [result.triggerId],
        definition: "coding",
        objective: "continue handoff",
      });
      const child = (await app.store.tasks.get(routed.taskId))!;
      assert.equal(child.definition.id, "coding");
      assert.match(child.objective, /implement the flow handoff/);
      assert.equal(child.parentTaskId, taskId);
      assert.equal(child.traceId, result.traceId);
      assert.equal(child.handoffTriggerId, result.triggerId);
      assert.ok(
        (await app.events.list(taskId)).some((event) => event.kind === "handoff"),
      );
      assert.ok(
        (await app.events.list("router")).some((event) => event.kind === "handoff.routed"),
      );
    } finally {
      await h.close();
    }
  });
});
