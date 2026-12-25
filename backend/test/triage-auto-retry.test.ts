import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readTriggerPayload } from "../src/ingress/text.js";
import { classifyTransientFailure } from "../src/triage/index.js";
import type { AppConfig } from "../src/config.js";
import {
  FIXTURE_WORKS,
  setFixtureTeams,
  temporaryApp,
} from "./helpers/harness.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

const MALFORMED_SSE_SUMMARY =
  "任务执行未完成：Error reading response: malformed server-sent event JSON.";

type Harness = Awaited<ReturnType<typeof temporaryApp>>;

const configure = (
  autoRetry: { enabled: boolean; maxAttempts: number } = {
    enabled: true,
    maxAttempts: 1,
  },
) => (config: AppConfig) => {
  setFixtureTeams(config, FIXTURE_WORKS, "dev-triage");
  config.execution.autoRetry = autoRetry;
};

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
  extra: { objective?: string; traceId?: string } = {},
) {
  return h.app.routerTools.startTask({
    sessionId: "router",
    toolCallId: `start:${definition}:${triggerId}`,
    runId: `start:${definition}`,
    triggerIds: [triggerId],
    definition,
    objective: extra.objective ?? "do the work",
    traceId: extra.traceId,
  });
}

async function setupPlanWithChecklist(h: Harness, itemId = "T-10") {
  const { app } = h;
  const trigger = (await app.submitConsole({ text: "plan work" })).trigger;
  const plan = (await app.store.tasks.get(
    (await startTask(h, trigger.id, "plan")).taskId,
  ))!;
  mkdirSync(join(plan.workspacePath, "docs"), { recursive: true });
  writeFileSync(
    join(plan.workspacePath, "docs", "development-tasks.md"),
    `# 开发任务清单\n### ${itemId} timer\n- [ ] ${itemId}\n`,
  );
  await app.store.tasks.complete(plan.id, ["pending"], "completed", {
    outcome: "completed",
    notice: "plan done",
    summary: "plan done",
    artifacts: ["docs/development-tasks.md"],
  });
  return plan;
}

async function dispatchFrontend(
  h: Harness,
  sourceTaskId: string,
  itemId = "T-10",
) {
  const handoff = await h.app.handoffService.requestHandoff({
    sourceTaskId,
    targetDefinition: "frontend",
    objective: `Implement ${itemId} timer`,
    artifactPath: "docs/development-tasks.md",
    taskItemIds: [itemId],
    autoDispatch: true,
    relationKind: "handoff",
    initiatedBy: "worker",
  });
  return (await h.app.store.tasks.get(
    (await startTask(h, handoff.triggerId, "frontend", {
      objective: `Implement ${itemId} timer`,
    })).taskId,
  ))!;
}

async function markFailed(
  h: Harness,
  taskId: string,
  summary: string,
  emitSseSignal: boolean,
) {
  await h.app.store.tasks.complete(taskId, ["pending"], "failed", {
    outcome: "failed",
    notice: `任务执行未完成：${summary}`,
    summary,
  });
  if (emitSseSignal) {
    h.app.events.emit({
      scope: taskId,
      kind: "warning",
      summary: "Model SSE malformed_sse_exhausted (attempt 3, malformed_json)",
      payload: { reason: "malformed_sse_exhausted", attempt: 3, detail: "malformed_json" },
    });
    h.app.events.emit({
      scope: taskId,
      kind: "error",
      summary,
      payload: { failureKind: "malformed_sse" },
    });
  } else {
    h.app.events.emit({
      scope: taskId,
      kind: "error",
      summary,
      payload: {},
    });
  }
}

describe("transient failure classification", () => {
  it("classifies malformed SSE errors only", () => {
    assert.equal(classifyTransientFailure(MALFORMED_SSE_SUMMARY), "malformed_sse");
    assert.equal(classifyTransientFailure("malformed_sse_exhausted"), "malformed_sse");
    assert.equal(classifyTransientFailure("Model call budget exceeded"), null);
    assert.equal(classifyTransientFailure("response_length limit reached"), null);
  });
});

describe("automatic re-dispatch on transient transport failures", () => {
  it("re-dispatches malformed SSE failures once and escalates to triage after the limit", async () => {
    const h = await temporaryApp(undefined, configure());
    try {
      const { app } = h;
      const plan = await setupPlanWithChecklist(h);
      const worker = await dispatchFrontend(h, plan.id);
      await markFailed(h, worker.id, MALFORMED_SSE_SUMMARY, true);

      const before = new Set((await pendingHandoffTriggers(h)).map((t) => t.id));
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: worker.id,
        outcome: "failed",
        definitionId: "frontend",
      });
      const [reassignTrigger] = (await pendingHandoffTriggers(h)).filter(
        (t) => !before.has(t.id),
      );
      assert.ok(reassignTrigger, "expected an automatic reassign trigger");
      const payload = readTriggerPayload(app.paths, reassignTrigger);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.relationKind, "reassign");
      assert.equal(handoff.autoDispatch, true);
      assert.equal(handoff.targetDefinition, "frontend");
      assert.deepEqual(handoff.taskItemIds, ["T-10"]);
      assert.equal(handoff.sourceOutcome, "failed");
      assert.match(String(handoff.reason), /自动重派/);
      assert.match(String(payload?.text), /^Implement T-10 timer\nReassign reason:/);
      assert.match(String(payload?.text), /# 开发任务清单/);
      assert.equal(
        String(payload?.text).split("# Handoff payload").length - 1,
        1,
        "reassign objective must not inline the prior handoff payload twice",
      );
      assert.equal(
        (await pendingHandoffTriggers(h)).filter(
          (t) =>
            !before.has(t.id) &&
            (readTriggerPayload(app.paths, t)?.handoff as Record<string, unknown>)
              ?.relationKind === "worker_completion",
        ).length,
        0,
        "first transient failure must not notify triage yet",
      );

      assert.equal(await app.routerLoop.tick(), true);
      const retried = (await app.store.tasks.list()).find(
        (task) =>
          task.definition.id === "frontend" &&
          task.parentTaskId === worker.id &&
          task.traceId === plan.traceId,
      );
      assert.ok(retried);
      await markFailed(h, retried!.id, MALFORMED_SSE_SUMMARY, true);

      const beforeEscalation = new Set(
        (await pendingHandoffTriggers(h)).map((t) => t.id),
      );
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: retried!.id,
        outcome: "failed",
        definitionId: "frontend",
      });
      const [noticeTrigger] = (await pendingHandoffTriggers(h)).filter(
        (t) => !beforeEscalation.has(t.id),
      );
      assert.ok(noticeTrigger, "expected escalation to triage after retry limit");
      const noticePayload = readTriggerPayload(app.paths, noticeTrigger);
      const notice = (noticePayload?.handoff as Record<string, unknown>)
        .completionNotice as Record<string, unknown>;
      assert.equal(notice.workerTaskId, retried!.id);
      assert.equal(notice.retryableFailure, true);
      assert.equal(notice.autoRetryAttempt, 2);
      assert.match(String(noticePayload?.text), /retryableFailure=true/);
      assert.equal(
        (await pendingHandoffTriggers(h)).filter(
          (t) =>
            !beforeEscalation.has(t.id) &&
            (readTriggerPayload(app.paths, t)?.handoff as Record<string, unknown>)
              ?.relationKind === "reassign",
        ).length,
        0,
      );
    } finally {
      await h.close();
    }
  });

  it("does not re-dispatch non-transient failures", async () => {
    const h = await temporaryApp(undefined, configure());
    try {
      const { app } = h;
      const plan = await setupPlanWithChecklist(h);
      const worker = await dispatchFrontend(h, plan.id);
      const summary = "任务执行未完成：TypeError: cannot read properties of undefined";
      await markFailed(h, worker.id, summary, false);

      const before = new Set((await pendingHandoffTriggers(h)).map((t) => t.id));
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: worker.id,
        outcome: "failed",
        definitionId: "frontend",
      });
      const created = (await pendingHandoffTriggers(h)).filter(
        (t) => !before.has(t.id),
      );
      assert.equal(created.length, 1);
      const payload = readTriggerPayload(app.paths, created[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.relationKind, "worker_completion");
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.retryableFailure, undefined);
      assert.equal(notice.autoRetryAttempt, undefined);
    } finally {
      await h.close();
    }
  });

  it("respects the disabled switch and still surfaces retry diagnostics to triage", async () => {
    const h = await temporaryApp(
      undefined,
      configure({ enabled: false, maxAttempts: 1 }),
    );
    try {
      const { app } = h;
      const plan = await setupPlanWithChecklist(h);
      const worker = await dispatchFrontend(h, plan.id);
      await markFailed(h, worker.id, MALFORMED_SSE_SUMMARY, true);

      const before = new Set((await pendingHandoffTriggers(h)).map((t) => t.id));
      await app.triageCompletion.notifyWorkerCompletion({
        taskId: worker.id,
        outcome: "failed",
        definitionId: "frontend",
      });
      const created = (await pendingHandoffTriggers(h)).filter(
        (t) => !before.has(t.id),
      );
      assert.equal(created.length, 1);
      const payload = readTriggerPayload(app.paths, created[0]!);
      const handoff = payload?.handoff as Record<string, unknown>;
      assert.equal(handoff.relationKind, "worker_completion");
      const notice = handoff.completionNotice as Record<string, unknown>;
      assert.equal(notice.retryableFailure, true);
      assert.equal(notice.autoRetryAttempt, 1);
    } finally {
      await h.close();
    }
  });
});
