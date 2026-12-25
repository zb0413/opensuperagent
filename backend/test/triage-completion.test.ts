import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readTriggerPayload } from "../src/ingress/text.js";
import { importSeed } from "../src/catalog/index.js";
import { TRIAGE_CORE_PROMPT } from "../src/triage/prompts.js";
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
      assert.equal(notice.allWorkersDone, false);
      assert.deepEqual(notice.remainingTaskIds, []);
      assert.equal(notice.checklistTotal, 1);
      assert.deepEqual(notice.checklistPendingIds, ["item 1"]);
      assert.equal(notice.responseLengthTruncated, undefined);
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
      assert.ok(triage!.definition.systemPrompt.includes(TRIAGE_CORE_PROMPT));
    } finally {
      await h.close();
    }
  });

  it("notifies requirements triage when a completion notice has a requirements-document artifact but no development task list", async () => {
    const h = await temporaryApp(undefined, (config) => {
      setFixtureTeams(
        config,
        ["requirements-triage", "requirements-grill", "requirements-review"],
        "requirements-triage",
      );
    });
    try {
      const { app } = h;
      await importSeed(app.store, resolve("teams/requirements"));
      const trigger = (await app.submitConsole({ text: "check requirements" })).trigger;
      const started = await startTask(h, trigger.id, "requirements-review");
      const task = (await app.store.tasks.get(started.taskId))!;
      mkdirSync(join(task.workspacePath, "docs"), { recursive: true });
      writeFileSync(join(task.workspacePath, "docs", "requirements.md"), "# Requirements\n");
      await app.store.tasks.complete(task.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "需求说明已获人工最终确认",
        summary: "requirements complete",
        artifacts: ["docs/requirements.md"],
        artifactTypes: ["requirements-document"],
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: task.id,
        outcome: "completed",
        definitionId: "requirements-review",
      });

      const handoffTriggers = await pendingHandoffTriggers(h);
      assert.equal(handoffTriggers.length, 1);
      const payload = readTriggerPayload(app.paths, handoffTriggers[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.targetDefinition, "requirements-triage");
      assert.equal(handoff.relationKind, "worker_completion");
      assert.equal(handoff.autoDispatch, true);
      assert.equal(handoff.artifactType, "requirements-document");
      assert.match(String(payload?.text), /# Requirements/);

      assert.equal(await app.routerLoop.tick(), true);
      const triage = (await app.store.tasks.list()).find(
        (candidate) =>
          candidate.definition.id === "requirements-triage" &&
          candidate.traceId === task.traceId,
      );
      assert.ok(triage);
    } finally {
      await h.close();
    }
  });

  it("retries a completion notice without artifacts when the first handoff attempt fails", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "implement feature Z" })).trigger;
      const started = await startTask(h, trigger.id, "plan");
      const task = (await app.store.tasks.get(started.taskId))!;
      mkdirSync(join(task.workspacePath, "docs"), { recursive: true });
      writeFileSync(
        join(task.workspacePath, "docs", "development-tasks.md"),
        "# Tasks\n",
      );
      await app.store.tasks.complete(task.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "done",
        artifacts: ["docs/development-tasks.md"],
      });

      const original = app.handoffService.requestHandoff.bind(app.handoffService);
      let attempts = 0;
      (app.handoffService as { requestHandoff: typeof app.handoffService.requestHandoff })
        .requestHandoff = async (request) => {
          attempts += 1;
          if (attempts === 1) throw new Error("simulated handoff failure");
          return original(request);
        };

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: task.id,
        outcome: "completed",
        definitionId: "plan",
      });

      assert.equal(attempts, 2);
      const handoffTriggers = await pendingHandoffTriggers(h);
      assert.equal(handoffTriggers.length, 1);
      const payload = readTriggerPayload(app.paths, handoffTriggers[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.targetDefinition, "dev-triage");
      assert.equal(handoff.relationKind, "worker_completion");
      const events = await app.events.list(task.id);
      assert.ok(
        events.some(
          (event) =>
            event.kind === "warning" &&
            /retried without artifacts/.test(event.summary),
        ),
      );
    } finally {
      await h.close();
    }
  });

  it("notifies triage when the worker's own handoff fails to dispatch", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "implement feature Y" })).trigger;
      const started = await startTask(h, trigger.id, "plan");
      const task = (await app.store.tasks.get(started.taskId))!;
      const pending = await app.store.inbox.listPending(task.id);
      await app.store.inbox.markDone(pending.map((item) => item.id));

      const submitted = await app.workerControls.submitResult({
        taskId: task.id,
        sessionId: task.id,
        runId: "submit:bad-handoff",
        toolCallId: "submit:bad-handoff",
        outcome: "completed",
        notice: "T2 done",
        summary: "T2 done",
        handoff: {
          targetDefinition: "T3 keyboard input (a task title, not a worker id)",
          relationKind: "handoff",
          autoDispatch: true,
          objective: "do T3",
        },
      });
      assert.equal(submitted.ok, true);
      assert.match(submitted.warning ?? "", /not dispatched/);

      const handoffTriggers = await pendingHandoffTriggers(h);
      assert.equal(handoffTriggers.length, 1);
      const payload = readTriggerPayload(app.paths, handoffTriggers[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.targetDefinition, "dev-triage");
      assert.equal(handoff.relationKind, "worker_completion");
      assert.equal(handoff.autoDispatch, true);

      assert.equal(await app.routerLoop.tick(), true);
      const triage = (await app.store.tasks.list()).find(
        (candidate) =>
          candidate.definition.id === "dev-triage" && candidate.traceId === task.traceId,
      );
      assert.ok(triage);
    } finally {
      await h.close();
    }
  });

  it("flags response-length truncation in the completion notice and objective", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "verify 12 levels" })).trigger;
      const started = await startTask(h, trigger.id, "plan");
      const task = (await app.store.tasks.get(started.taskId))!;
      await app.store.tasks.complete(task.id, ["pending"], "failed", {
        outcome: "failed",
        notice: "truncated",
        summary: "模型在两次自动提醒后仍未提交任务结果，已停止执行。可重试或更换模型。",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: task.id,
        outcome: "failed",
        definitionId: "plan",
      });

      const pendingHandoff = await pendingHandoffTriggers(h);
      assert.equal(pendingHandoff.length, 1);
      const payload = readTriggerPayload(app.paths, pendingHandoff[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.responseLengthTruncated, true);
      assert.match(String(payload?.text), /responseLengthTruncated=true/);
      assert.match(
        String(payload?.text),
        /split it into smaller self-contained subtasks/,
      );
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

  it("marks checklist items settled only when their worker task is terminal", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "plan work" })).trigger;
      const planStarted = await startTask(h, trigger.id, "plan");
      const planTask = (await app.store.tasks.get(planStarted.taskId))!;
      mkdirSync(join(planTask.workspacePath, "docs"), { recursive: true });
      writeFileSync(
        join(planTask.workspacePath, "docs", "development-tasks.md"),
        "# Development tasks\n### T-01 backend scaffold\n### T-02 frontend scaffold\n",
      );
      await app.store.tasks.complete(planTask.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "plan done",
        summary: "plan done",
        artifacts: ["docs/development-tasks.md"],
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: planTask.id,
        outcome: "completed",
        definitionId: "plan",
      });
      let payload = readTriggerPayload(
        app.paths,
        (await pendingHandoffTriggers(h))[0]!,
      );
      let notice = (payload?.handoff as Record<string, unknown>)
        .completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, false);
      assert.equal(notice.checklistTotal, 2);
      assert.deepEqual(notice.checklistPendingIds, ["T-01", "T-02"]);

      const backendTrigger = (await app.submitConsole({ text: "dispatch" }))
        .trigger;
      const backendStarted = await startTask(
        h,
        backendTrigger.id,
        "backend",
        {
          traceId: planTask.traceId,
          sourceTaskId: planTask.id,
          parentTaskId: planTask.id,
          objective: "Implement T-01 backend scaffold",
        },
      );
      await app.store.tasks.complete(backendStarted.taskId, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "T-01 implemented",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: backendStarted.taskId,
        outcome: "completed",
        definitionId: "backend",
      });
      const triggers = await pendingHandoffTriggers(h);
      payload = readTriggerPayload(app.paths, triggers[triggers.length - 1]!);
      notice = (payload?.handoff as Record<string, unknown>)
        .completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, false);
      assert.deepEqual(notice.checklistPendingIds, ["T-02"]);
    } finally {
      await h.close();
    }
  });

  it("rejects a triage conclusion while checklist items are pending and holds it for confirmation afterwards", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const planTrigger = (await app.submitConsole({ text: "plan work" }))
        .trigger;
      const planStarted = await startTask(h, planTrigger.id, "plan");
      const planTask = (await app.store.tasks.get(planStarted.taskId))!;
      mkdirSync(join(planTask.workspacePath, "docs"), { recursive: true });
      writeFileSync(
        join(planTask.workspacePath, "docs", "development-tasks.md"),
        "# Development tasks\n### T-01 backend scaffold\n",
      );
      await app.store.tasks.complete(planTask.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "plan done",
        summary: "plan done",
        artifacts: ["docs/development-tasks.md"],
      });

      const triageTrigger = (await app.submitConsole({ text: "triage" }))
        .trigger;
      const triageStarted = await startTask(h, triageTrigger.id, "dev-triage", {
        traceId: planTask.traceId,
        sourceTaskId: planTask.id,
        parentTaskId: planTask.id,
      });
      const pending = await app.store.inbox.listPending(triageStarted.taskId);
      await app.store.inbox.markDone(pending.map((item) => item.id));

      const rejected = await app.workerControls.submitResult({
        taskId: triageStarted.taskId,
        sessionId: triageStarted.taskId,
        runId: "gate:1",
        toolCallId: "gate:1",
        outcome: "completed",
        notice: "concluding",
        summary: "all done",
      });
      assert.equal(rejected.ok, false);
      assert.match(rejected.reason, /T-01/);
      assert.equal(
        (await app.store.tasks.get(triageStarted.taskId))!.status,
        "pending",
      );

      const backendTrigger = (await app.submitConsole({ text: "dispatch" }))
        .trigger;
      const backendStarted = await startTask(
        h,
        backendTrigger.id,
        "backend",
        {
          traceId: planTask.traceId,
          sourceTaskId: planTask.id,
          parentTaskId: triageStarted.taskId,
          objective: "Implement T-01 backend scaffold",
        },
      );
      await app.store.tasks.complete(backendStarted.taskId, ["pending"], "completed", {
        outcome: "completed",
        notice: "done",
        summary: "T-01 implemented",
      });

      const accepted = await app.workerControls.submitResult({
        taskId: triageStarted.taskId,
        sessionId: triageStarted.taskId,
        runId: "gate:2",
        toolCallId: "gate:2",
        outcome: "completed",
        notice: "concluding",
        summary: "all done",
      });
      assert.equal(accepted.ok, true);
      const triage = (await app.store.tasks.get(triageStarted.taskId))!;
      assert.equal(triage.status, "waiting");
      assert.equal(triage.result?.awaitingConfirmation, true);

      await app.confirmTask(triage.id);
      assert.equal((await app.store.tasks.get(triage.id))!.status, "completed");
    } finally {
      await h.close();
    }
  });

  it("holds a triage conclusion for human confirmation without a checklist", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const trigger = (await app.submitConsole({ text: "route me" })).trigger;
      const triageStarted = await startTask(h, trigger.id, "dev-triage");
      const pending = await app.store.inbox.listPending(triageStarted.taskId);
      await app.store.inbox.markDone(pending.map((item) => item.id));

      const submitted = await app.workerControls.submitResult({
        taskId: triageStarted.taskId,
        sessionId: triageStarted.taskId,
        runId: "confirm:1",
        toolCallId: "confirm:1",
        outcome: "completed",
        notice: "forwarded",
        summary: "forwarded",
      });
      assert.equal(submitted.ok, true);
      const triage = (await app.store.tasks.get(triageStarted.taskId))!;
      assert.equal(triage.status, "waiting");
      assert.equal(triage.result?.awaitingConfirmation, true);
    } finally {
      await h.close();
    }
  });

  it("keeps T-02..T-17 pending when a full checklist is inlined by artifactPath and only T-01 is dispatched", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const pendingIds = Array.from(
        { length: 17 },
        (_, i) => `T-${String(i + 1).padStart(2, "0")}`,
      );
      const checklist = (checked: boolean) =>
        [
          "# 开发任务清单 · 数独游戏",
          ...pendingIds.map(
            (id) =>
              `### ${id} item ${id}\n- [${checked ? "x" : " "}] ${id}\n- 依赖：无`,
          ),
        ].join("\n");

      const planTrigger = (await app.submitConsole({ text: "plan work" })).trigger;
      const plan = (await app.store.tasks.get(
        (await startTask(h, planTrigger.id, "plan")).taskId,
      ))!;
      mkdirSync(join(plan.workspacePath, "docs"), { recursive: true });
      writeFileSync(
        join(plan.workspacePath, "docs", "development-tasks.md"),
        checklist(false),
      );
      await app.store.tasks.complete(plan.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "plan done",
        summary: "plan done",
        artifacts: ["docs/development-tasks.md"],
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: plan.id,
        outcome: "completed",
        definitionId: "plan",
      });
      assert.equal(await app.routerLoop.tick(), true);
      const triage = (await app.store.tasks.list()).find(
        (candidate) =>
          candidate.definition.id === "dev-triage" &&
          candidate.traceId === plan.traceId,
      )!;
      assert.ok(triage);
      const beforeDispatch = new Set((await pendingHandoffTriggers(h)).map((t) => t.id));
      const triageInbox = await app.store.inbox.listPending(triage.id);
      await app.store.inbox.markDone(triageInbox.map((item) => item.id));
      const dispatched = await app.workerControls.submitResult({
        taskId: triage.id,
        sessionId: triage.id,
        runId: "dispatch:T-01",
        toolCallId: "dispatch:T-01",
        outcome: "completed",
        notice: "dispatch T-01",
        summary: "dispatch T-01",
        handoff: {
          targetDefinition: "frontend",
          relationKind: "handoff",
          autoDispatch: true,
          artifactPath: "docs/development-tasks.md",
          taskItemIds: ["T-01"],
          objective: "T-01 scaffold",
        },
      });
      assert.equal(dispatched.ok, true);
      const [dispatchTrigger] = (await pendingHandoffTriggers(h)).filter(
        (t) => !beforeDispatch.has(t.id),
      );
      assert.ok(dispatchTrigger);
      const dispatchPayload = readTriggerPayload(app.paths, dispatchTrigger);
      const dispatchHandoff = dispatchPayload?.handoff as Record<string, unknown>;
      assert.deepEqual(dispatchHandoff.taskItemIds, ["T-01"]);
      assert.match(String(dispatchPayload?.text), /# Handoff payload/);
      assert.match(String(dispatchPayload?.text), /### T-17/);

      const frontend = (await app.store.tasks.get(
        (await startTask(h, dispatchTrigger.id, "frontend")).taskId,
      ))!;
      assert.match(frontend.objective, /### T-17/);
      await app.store.tasks.complete(frontend.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "T-01 done",
        summary: "T-01 scaffold done",
        artifacts: ["index.html", "css/style.css"],
      });

      const beforeComplete = new Set((await pendingHandoffTriggers(h)).map((t) => t.id));
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: frontend.id,
        outcome: "completed",
        definitionId: "frontend",
      });
      const [completionTrigger] = (await pendingHandoffTriggers(h)).filter(
        (t) => !beforeComplete.has(t.id),
      );
      assert.ok(completionTrigger);
      const completionPayload = readTriggerPayload(app.paths, completionTrigger);
      const notice = (completionPayload?.handoff as Record<string, unknown>)
        .completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, false);
      assert.equal(notice.checklistTotal, 17);
      assert.deepEqual(notice.checklistPendingIds, pendingIds.slice(1));
      assert.deepEqual(notice.workerTaskItemIds, ["T-01"]);
      assert.deepEqual(notice.changedFiles, ["index.html", "css/style.css"]);
      assert.doesNotMatch(String(completionPayload?.text), /### T-02/);

      assert.equal(await app.routerLoop.tick(), true);
      const triage2 = (await app.store.tasks.list()).find(
        (candidate) =>
          candidate.definition.id === "dev-triage" &&
          candidate.traceId === plan.traceId &&
          candidate.id !== triage.id,
      )!;
      assert.ok(triage2);
      // Triage ticking every checkbox [x] must not bypass the completion gate.
      writeFileSync(
        join(plan.workspacePath, "docs", "development-tasks.md"),
        checklist(true),
      );
      const triage2Inbox = await app.store.inbox.listPending(triage2.id);
      await app.store.inbox.markDone(triage2Inbox.map((item) => item.id));
      const rejected = await app.workerControls.submitResult({
        taskId: triage2.id,
        sessionId: triage2.id,
        runId: "gate:checked",
        toolCallId: "gate:checked",
        outcome: "completed",
        notice: "concluding",
        summary: "all checked",
      });
      assert.equal(rejected.ok, false);
      assert.match(rejected.reason, /T-02/);
      assert.match(rejected.reason, /T-17/);
    } finally {
      await h.close();
    }
  });

  it("falls back to stripped objective text when handoff has no structured taskItemIds", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const pendingIds = Array.from(
        { length: 17 },
        (_, i) => `T-${String(i + 1).padStart(2, "0")}`,
      );
      const checklist = [
        "# 开发任务清单",
        ...pendingIds.map((id) => `### ${id} item ${id}\n- [ ] ${id}`),
      ].join("\n");
      const planTrigger = (await app.submitConsole({ text: "plan work" })).trigger;
      const plan = (await app.store.tasks.get(
        (await startTask(h, planTrigger.id, "plan")).taskId,
      ))!;
      mkdirSync(join(plan.workspacePath, "docs"), { recursive: true });
      writeFileSync(join(plan.workspacePath, "docs", "development-tasks.md"), checklist);
      await app.store.tasks.complete(plan.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "plan done",
        summary: "plan done",
        artifacts: ["docs/development-tasks.md"],
      });

      const handoff = await app.handoffService.requestHandoff({
        sourceTaskId: plan.id,
        targetDefinition: "frontend",
        objective: "Implement T-01 scaffold",
        artifactPath: "docs/development-tasks.md",
        autoDispatch: true,
        relationKind: "handoff",
        initiatedBy: "worker",
      });
      const frontend = (await app.store.tasks.get(
        (await startTask(h, handoff.triggerId, "frontend")).taskId,
      ))!;
      assert.match(frontend.objective, /### T-17/);
      await app.store.tasks.complete(frontend.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "T-01 done",
        summary: "T-01 done",
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: frontend.id,
        outcome: "completed",
        definitionId: "frontend",
      });
      const triggers = await pendingHandoffTriggers(h);
      const payload = readTriggerPayload(app.paths, triggers[triggers.length - 1]!);
      const notice = (payload?.handoff as Record<string, unknown>)
        .completionNotice as Record<string, unknown>;
      assert.equal(notice.allWorkersDone, false);
      assert.deepEqual(notice.checklistPendingIds, pendingIds.slice(1));
      assert.deepEqual(notice.workerTaskItemIds, []);
    } finally {
      await h.close();
    }
  });

  it("settles T-03 and T-09 once when a worker updates and reports the shared checklist file", async () => {
    const h = await temporaryApp(undefined, enableTriage);
    try {
      const { app } = h;
      const checklistText = [
        "# 开发任务清单",
        "### T-03 题目生成引擎\n- [ ] T-03\n",
        "### T-09 提示功能\n- [ ] T-09\n",
      ].join("\n");
      const planTrigger = (await app.submitConsole({ text: "plan work" })).trigger;
      const plan = (await app.store.tasks.get(
        (await startTask(h, planTrigger.id, "plan")).taskId,
      ))!;
      mkdirSync(join(plan.workspacePath, "docs"), { recursive: true });
      writeFileSync(join(plan.workspacePath, "docs", "development-tasks.md"), checklistText);
      await app.store.tasks.complete(plan.id, ["pending"], "completed", {
        outcome: "completed",
        notice: "plan done",
        summary: "plan done",
        artifacts: ["docs/development-tasks.md"],
      });

      await app.triageCompletion.notifyWorkerCompletion({
        taskId: plan.id,
        outcome: "completed",
        definitionId: "plan",
      });

      const consumeNotice = async (workerTaskId: string) => {
        const triggers = await pendingHandoffTriggers(h);
        for (const trigger of triggers) {
          const payload = readTriggerPayload(app.paths, trigger);
          const notice = (payload?.handoff as Record<string, unknown>)
            .completionNotice as Record<string, unknown> | undefined;
          if (notice?.workerTaskId === workerTaskId) {
            const triage = (await app.store.tasks.get(
              (await startTask(h, trigger.id, "dev-triage")).taskId,
            ))!;
            return { notice, triage };
          }
        }
        assert.fail(`no completion notice for ${workerTaskId}`);
      };

      let lastNotice: Record<string, unknown> | undefined;
      let sourceTaskId = plan.id;
      for (const [itemId, codeFile] of [
        ["T-03", "js/generator.js"],
        ["T-09", "js/app.js"],
      ] as const) {
        const { notice: incoming, triage } = await consumeNotice(sourceTaskId);
        assert.equal(
          (incoming.checklistPendingIds as string[]).includes(itemId),
          true,
          `${itemId} should be pending before dispatch`,
        );
        await app.store.tasks.complete(triage.id, ["pending"], "completed", {
          outcome: "completed",
          notice: `dispatch ${itemId}`,
          summary: `dispatch ${itemId}`,
        });
        const handoff = await app.handoffService.requestHandoff({
          sourceTaskId: triage.id,
          targetDefinition: "frontend",
          objective: `Implement ${itemId}`,
          artifactPath: "docs/development-tasks.md",
          taskItemIds: [itemId],
          autoDispatch: true,
          relationKind: "handoff",
          initiatedBy: "worker",
        });
        const worker = (await app.store.tasks.get(
          (await startTask(h, handoff.triggerId, "frontend")).taskId,
        ))!;
        // Shared workspace: worker ticks the checkbox and reports the checklist
        // alongside its code artifacts, as in the 2026-12-24 sudoku trace.
        writeFileSync(
          join(plan.workspacePath, "docs", "development-tasks.md"),
          checklistText.replace(`- [ ] ${itemId}`, `- [x] ${itemId}`),
        );
        await app.store.tasks.complete(worker.id, ["pending"], "completed", {
          outcome: "completed",
          notice: `${itemId} done`,
          summary: `${itemId} done`,
          artifacts: [codeFile, "docs/development-tasks.md"],
        });
        await app.triageCompletion.notifyWorkerCompletion({
          taskId: worker.id,
          outcome: "completed",
          definitionId: "frontend",
        });
        const { notice } = await consumeNotice(worker.id);
        lastNotice = notice;
        assert.equal(notice.checklistTotal, 2);
        assert.deepEqual(notice.workerTaskItemIds, [itemId]);
        assert.equal(
          (notice.checklistPendingIds as string[]).includes(itemId),
          false,
          `${itemId} must not stay pending after its terminal worker task settled`,
        );
        sourceTaskId = worker.id;
      }
      assert.deepEqual(lastNotice!.checklistPendingIds, []);
    } finally {
      await h.close();
    }
  });
});

describe("triage and plan prompt rules", () => {
  it("requires status update, pre-dispatch check and failure routing in the core prompt", () => {
    for (const phrase of [
      "更新任务状态",
      "派发前检查任务状态",
      "非关键路径任务失败",
      "继续分发后续任务",
      "关键路径（必须完成才能继续）任务失败",
      "不继续分发任务",
      "needs_input",
      "completionNotice",
      "长度截断阶段处理",
      "禁止原样重试同一个大 objective",
      "拆任务分步执行",
      "先探测系统环境与工作路径",
    ]) {
      assert.ok(
        TRIAGE_CORE_PROMPT.includes(phrase),
        `TRIAGE_CORE_PROMPT should include: ${phrase}`,
      );
    }
  });

  it("requires every plan task to declare its dependencies", () => {
    const definition = readFileSync(
      new URL("../teams/developer/definitions/plan.yaml", import.meta.url),
      "utf8",
    );
    assert.match(definition, /依赖：T-xx, T-yy/);
    assert.match(definition, /依赖：无/);
    assert.match(definition, /按依赖顺序列出每项任务/);
  });
});
