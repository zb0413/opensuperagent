import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTriggerPayload } from "../src/ingress/text.js";
import {
  FIXTURE_WORKS,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";
import type { AppConfig } from "../src/config.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

const enableTriage = (config: AppConfig) => {
  setFixtureTeams(config, FIXTURE_WORKS, "dev-triage");
};

type Harness = Awaited<ReturnType<typeof temporaryApp>>;

async function pendingHandoffTriggers(h: Harness) {
  const pending = await h.app.store.inbox.listPending("router");
  const triggers = await Promise.all(
    pending.map((item) => h.app.store.triggers.get(item.triggerId)),
  );
  return triggers.filter(
    (candidate): candidate is NonNullable<typeof candidate> =>
      candidate?.source === "handoff",
  );
}

async function startTask(
  h: Harness,
  triggerId: string,
  definition: string,
  extra: {
    objective?: string;
    traceId?: string;
    sourceTaskId?: string | null;
    parentTaskId?: string | null;
  } = {},
) {
  return h.app.routerTools.startTask({
    sessionId: "router",
    toolCallId: `start:${definition}:${triggerId}`,
    runId: `start:${definition}`,
    triggerIds: [triggerId],
    definition,
    objective: extra.objective ?? "do the work",
    traceId: extra.traceId,
    sourceTaskId: extra.sourceTaskId,
    parentTaskId: extra.parentTaskId,
  });
}

describe("triage worker completion notifications", () => {
  it("notifies the team triage after a worker submits and dispatches it on the same trace", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "implement feature X" })).trigger;
      const started = await startTask(h, trigger.id, "plan");
      const task = (await app.store.tasks.get(started.taskId))!;
      mkdirSync(join(task.workspacePath, "docs"), { recursive: true });
      writeFileSync(
        join(task.workspacePath, "docs", "development-tasks.md"),
        "# Development tasks\n- [ ] item 1\n",
      );
      const pending = await app.store.inbox.listPending(task.id);
      await app.store.inbox.markDone(pending.map((item) => item.id));

      const submitted = await app.workerControls.submitResult({
        taskId: task.id,
        sessionId: task.id,
        runId: "submit:plan",
        toolCallId: "submit:plan:1",
        outcome: "completed",
        notice: "任务清单已生成",
        summary: "decomposed into 1 item",
        artifacts: ["docs/development-tasks.md"],
      });
      assert.equal(submitted.ok, true);

      const handoffTriggers = await pendingHandoffTriggers(h);
      assert.equal(handoffTriggers.length, 1);
      const handoffTrigger = handoffTriggers[0]!;
      assert.equal(handoffTrigger.source, "handoff");
      const payload = readTriggerPayload(app.paths, handoffTrigger);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.targetDefinition, "dev-triage");
      assert.equal(handoff.relationKind, "worker_completion");
      assert.equal(handoff.autoDispatch, true);
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.workerId, "plan");
      assert.equal(notice.workerTaskId, task.id);
      assert.equal(notice.traceId, task.traceId);
      assert.equal(notice.allWorkersDone, true);
      assert.deepEqual(notice.remainingTaskIds, []);
      assert.match(String(payload?.text), /\[worker_completion\]/);
      assert.match(String(payload?.text), /item 1/);

      assert.equal(await app.routerLoop.tick(), true);
      const triage = (await app.store.tasks.list()).find(
        (candidate) =>
          candidate.definition.id === "dev-triage" && candidate.traceId === task.traceId,
      );
      assert.ok(triage);
      assert.equal(triage!.parentTaskId, task.id);
      assert.equal(triage!.sourceTaskId, task.sourceTaskId || task.id);
      assert.match(triage!.definition.systemPrompt, /Team scope \(id=fixture\)/);
    } finally {
      await h.close();
    }
  });

  it("reports remaining and failed tasks in the completion snapshot and stays idempotent", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const triggerA = (await app.submitConsole({ text: "plan work" })).trigger;
      const planStarted = await startTask(h, triggerA.id, "plan");
      const planTask = (await app.store.tasks.get(planStarted.taskId))!;

      const triggerB = (await app.submitConsole({ text: "backend work" })).trigger;
      const backendStarted = await startTask(h, triggerB.id, "backend", {
        traceId: planTask.traceId,
        sourceTaskId: planTask.id,
        parentTaskId: planTask.id,
      });
      await app.store.tasks.complete(backendStarted.taskId, ["pending"], "failed", {
        outcome: "failed",
        notice: "failed",
        summary: "backend failed",
      });
      await app.store.tasks.complete(planTask.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "plan done",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: planTask.id,
        outcome: "completed",
        definitionId: "plan",
      });
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: planTask.id,
        outcome: "completed",
        definitionId: "plan",
      });

      const pendingHandoff = await pendingHandoffTriggers(h);
      assert.equal(pendingHandoff.length, 1);
      const payload = readTriggerPayload(app.paths, pendingHandoff[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, true);
      assert.deepEqual(notice.failedTaskIds, [backendStarted.taskId]);
      assert.deepEqual(notice.remainingTaskIds, []);
    } finally {
      await h.close();
    }
  });

  it("keeps pending worker tasks in remainingTaskIds", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const triggerA = (await app.submitConsole({ text: "plan work" })).trigger;
      const planStarted = await startTask(h, triggerA.id, "plan");
      const planTask = (await app.store.tasks.get(planStarted.taskId))!;

      const triggerB = (await app.submitConsole({ text: "backend work" })).trigger;
      const backendStarted = await startTask(h, triggerB.id, "backend", {
        traceId: planTask.traceId,
        sourceTaskId: planTask.id,
        parentTaskId: planTask.id,
      });
      await app.store.tasks.complete(planTask.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "plan done",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: planTask.id,
        outcome: "completed",
        definitionId: "plan",
      });

      const pendingHandoff = await pendingHandoffTriggers(h);
      assert.equal(pendingHandoff.length, 1);
      const payload = readTriggerPayload(app.paths, pendingHandoff[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, false);
      assert.deepEqual(notice.remainingTaskIds, [backendStarted.taskId]);
    } finally {
      await h.close();
    }
  });

  it("skips triage tasks so completion notices cannot loop", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "route me" })).trigger;
      const triageStarted = await startTask(h, trigger.id, "dev-triage");
      await app.store.tasks.complete(triageStarted.taskId, ["pending"], "completed", {
        outcome: "completed",
        notice: "forwarded",
        summary: "forwarded",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: triageStarted.taskId,
        outcome: "completed",
        definitionId: "dev-triage",
      });

      const handoffTriggers = await pendingHandoffTriggers(h);
      assert.deepEqual(handoffTriggers, []);
      assert.equal(
        await app.store.toolActions.get(
          triageStarted.taskId,
          `handoff:${triageStarted.taskId}:dev-triage`,
        ),
        null,
      );
    } finally {
      await h.close();
    }
  });
});
