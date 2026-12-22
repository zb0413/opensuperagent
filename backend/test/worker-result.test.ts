import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pizzaHarness, submitResultCall } from "./helpers/pizza.js";
import { temporaryApp } from "./helpers/harness.js";
import { currentClient } from "../src/storage/client.js";
import { buildResultFollowupPrompt } from "../src/worker/loop.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

it("builds agent-specific automatic follow-up prompts for missing results", () => {
  const pi = buildResultFollowupPrompt("pi", 1, 2);
  assert.match(pi, /automatic follow-up 1\/2/);
  assert.match(pi, /call the _submit_result tool/);
  assert.match(pi, /top level/);
  assert.match(pi, /Do not wrap the JSON in an "arguments" field/);
  assert.doesNotMatch(pi, /call the cli tool/);
  assert.doesNotMatch(pi, /_submit_result --outcome/);

  const pizza = buildResultFollowupPrompt("pizza", 2, 2);
  assert.match(pizza, /automatic follow-up 2\/2/);
  assert.match(
    pizza,
    /call the cli tool now with _submit_result --outcome completed/,
  );
  assert.doesNotMatch(pizza, /Do not wrap the JSON/);
});

it("injects truncated previous output into the automatic follow-up prompt", () => {
  const prompt = buildResultFollowupPrompt("pi", 2, 2, "TRUNCATED_MARKER content");
  assert.match(prompt, /previous output before the response was truncated/);
  assert.match(prompt, /TRUNCATED_MARKER content/);
  assert.match(prompt, /Continue from this output/);
  assert.match(prompt, /call the _submit_result tool/);

  const plain = buildResultFollowupPrompt("pi", 1, 2);
  assert.doesNotMatch(plain, /previous output before the response was truncated/);
});

it("continues a text-only Worker turn and completes through a later result submission", async () => {
  let calls = 0;
  const h = await pizzaHarness(() =>
    ++calls === 1
      ? { text: "The analysis is ready." }
      : {
          calls: [
            submitResultCall(
              {
                outcome: "completed",
                notice: "Done",
                summary: "Verified analysis",
              },
              "final-result",
            ),
          ],
        },
  );
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "active");
    assert.equal((await h.app.store.inbox.listPending(id)).length, 1);
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal(
      (await h.app.store.tasks.get(id))!.result!.summary,
      "Verified analysis",
    );
    assert.equal(calls, 2);
  } finally {
    await h.close();
  }
});

it("persists artifact types alongside artifacts from a submitted result", async () => {
  const h = await pizzaHarness(() => ({
    calls: [
      submitResultCall(
        {
          outcome: "completed",
          notice: "Ready",
          summary: "Requirements documented",
          artifacts: ["docs/requirements.md"],
          artifactTypes: ["requirements-document"],
        },
        "typed-result",
      ),
    ],
  }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    const task = (await h.app.store.tasks.get(id))!;
    assert.equal(task.status, "completed");
    assert.deepEqual(task.result!.artifacts, ["docs/requirements.md"]);
    assert.deepEqual(task.result!.artifactTypes, ["requirements-document"]);
  } finally {
    await h.close();
  }
});

it("persists the result-repair budget across restart and fails clearly after two follow-ups", async () => {
  const h = await pizzaHarness(() => ({
    text: "I am done, but forgot the result command.",
  }));
  let restarted: Awaited<ReturnType<typeof h.create>> | undefined;
  let originalStopped = false;
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "active");
    await h.app.stop();
    originalStopped = true;
    restarted = await h.create();
    await restarted.sessions.recoverIncomplete();
    await restarted.workerLoop.tick(id);
    assert.equal((await restarted.store.tasks.get(id))!.status, "active");
    await restarted.workerLoop.tick(id);
    assert.equal((await restarted.store.tasks.get(id))!.status, "failed");
    assert.match(
      (await restarted.store.tasks.get(id))!.result!.summary,
      /未提交任务结果/,
    );
    assert.equal((await restarted.store.inbox.listPending(id)).length, 0);
    assert.equal(await restarted.workerLoop.tick(id), false);
    assert.equal(h.requests.length, 3);
  } finally {
    await restarted?.stop();
    if (originalStopped) {
      await h.remote.close();
      rmSync(h.dir, { recursive: true, force: true });
    } else await h.close();
  }
});

it("reserves waiting for explicit needs_input and does not reuse an older request for input", async () => {
  let round = 0;
  const h = await pizzaHarness(() => {
    round++;
    if (round === 2) return { text: "Thanks; I have enough information now." };
    return {
      calls: [
        submitResultCall(
          {
            outcome: round === 1 ? "needs_input" : "completed",
            notice: round === 1 ? "Which format?" : "Done",
            summary:
              round === 1 ? "Please choose a format" : "Markdown is ready",
          },
          `result-${round}`,
        ),
      ],
    };
  });
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "waiting");
    assert.equal((await h.app.store.inbox.listPending(id)).length, 0);
    assert.equal(await h.app.workerLoop.tick(id), false);
    await h.app.submitConsole({ taskId: id, text: "Use Markdown" });
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "active");
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal(round, 3);
  } finally {
    await h.close();
  }
});

it("normalizes needs_input questions at the core result boundary", async () => {
  const h = await pizzaHarness(() => ({
    calls: [
      submitResultCall(
        {
          outcome: "needs_input",
          notice: "Choose one: A. Markdown B. JSON",
          summary: "Need the output format",
        },
        "needs-input-questions",
      ),
    ],
  }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    const task = (await h.app.store.tasks.get(id))!;
    assert.equal(task.status, "waiting");
    assert.deepEqual(task.result?.questions, [
      {
        id: "q1",
        type: "single",
        prompt: "Choose one: A. Markdown B. JSON",
        options: ["Markdown", "JSON"],
        required: true,
      },
    ]);
  } finally {
    await h.close();
  }
});

it("keeps a response-length stop non-blocking and allows an explicit retry in the same workspace", async () => {
  let retry = false;
  const h = await pizzaHarness(() =>
    retry
      ? {
          calls: [
            submitResultCall(
              { outcome: "completed", notice: "Done", summary: "Recovered" },
              "retry-result",
            ),
          ],
        }
      : { text: "Truncated response", finishReason: "length" },
  );
  try {
    const id = await h.task();
    const workspace = (await h.app.store.tasks.get(id))!.workspacePath;
    await h.app.workerLoop.tick(id);
    const warning = (await h.app.events.list(id)).find((event) => event.kind === "warning");
    assert.ok(warning, "expected a task-scoped warning for the length stop");
    retry = true;
    const message = await h.app.submitConsole({
      taskId: id,
      text: "Retry this task",
    });
    assert.deepEqual(message.decision, { kind: "task", taskId: id });
    assert.equal((await h.app.store.tasks.get(id))!.status, "active");
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal((await h.app.store.tasks.get(id))!.workspacePath, workspace);
    assert.ok(h.requests.length >= 2);
  } finally {
    await h.close();
  }
});

it("recovers legacy waiting tasks that never submitted a result without duplicating the recovery input", async () => {
  const h = await pizzaHarness(() => ({
    calls: [
      submitResultCall(
        {
          outcome: "completed",
          notice: "Done",
          summary: "Recovered legacy task",
        },
        "legacy-result",
      ),
    ],
  }));
  try {
    const id = await h.task();
    const batch = (await h.app.sessions.beginRun(id, () => "Legacy input"))!;
    await h.app.store.runs.transition(batch.run.id, "pending", "submitted");
    await h.app.store.runs.transition(batch.run.id, "submitted", "completed");
    await h.app.store.inbox.markDone(batch.items.map((item) => item.id));
    await h.app.store.tasks.transition(id, "pending", "waiting");
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "active");
    assert.equal((await h.app.store.inbox.listPending(id)).length, 1);
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal(h.requests.length, 1);
  } finally {
    await h.close();
  }
});

it("does not retry or fail an observer that omitted submit_result", async () => {
  const h = await pizzaHarness(() => ({ text: "unused" }));
  try {
    const def = (await h.app.store.catalog.getDefinition("plan"))!;
    const threadId = "thread-result-roles";
    const finishWithoutResult = async (name: string, role: "executor" | "observer") => {
      const task = await h.app.store.tasks.insert({
        ownerId: "owner",
        objective: name,
        definition: def,
        originTriggerId: "fixture",
        workspacePath: join(h.dir, name),
        status: "pending",
      });
      await h.app.store.tasks.addSubscription(task.id, threadId, role);
      const trigger = await h.app.store.triggers.insert({
        source: "console",
        externalId: `${name}-input`,
        threadId,
        actorId: "owner",
        payloadRef: `mem:${name}`,
        preview: `${name} input`,
        status: "routed",
      });
      await h.app.store.inbox.insertOrGet({
        target: task.id,
        triggerId: trigger.id,
      });
      const batch = (await h.app.sessions.beginRun(task.id, () => `${name} input`))!;
      await h.app.store.runs.transition(batch.run.id, "pending", "submitted");
      await h.app.store.runs.transition(batch.run.id, "submitted", "completed");
      await h.app.store.inbox.markDone(batch.items.map((item) => item.id));
      await h.app.store.tasks.transition(task.id, "pending", "waiting");
      return { taskId: task.id, runId: batch.run.id };
    };

    const executor = await finishWithoutResult("executor", "executor");
    const observer = await finishWithoutResult("observer", "observer");

    assert.equal(await h.app.workerLoop.tick(observer.taskId), false);
    assert.equal((await h.app.store.tasks.get(observer.taskId))!.status, "waiting");
    assert.equal((await h.app.store.tasks.get(observer.taskId))!.result, null);
    assert.equal((await h.app.store.inbox.listPending(observer.taskId)).length, 0);
    assert.equal(
      (await h.app.events.list(observer.taskId)).some(
        (event) =>
          event.kind === "continuation" || event.kind === "error",
      ),
      false,
    );

    const followUps = async () =>
      (await currentClient().trigger.findMany({
        where: { source: "system", externalId: { startsWith: "worker-result:" } },
        select: { externalId: true },
      })).map((row) => row.externalId);
    assert.deepEqual(await followUps(), []);

    assert.equal(await h.app.workerLoop.tick(executor.taskId), true);
    assert.equal((await h.app.store.tasks.get(executor.taskId))!.status, "active");
    assert.equal((await h.app.store.inbox.listPending(executor.taskId)).length, 1);
    assert.deepEqual(await followUps(), [`worker-result:${executor.runId}:1`]);
    assert.equal((await h.app.store.tasks.get(observer.taskId))!.status, "waiting");
    assert.equal(h.requests.length, 0);
  } finally {
    await h.close();
  }
});

it("reports blocked submit_result attempts without closing the task or duplicating diagnostics", async () => {
  const h = await temporaryApp();
  try {
    const start = async (objective: string) => {
      const trigger = (await h.app.submitConsole({ text: objective })).trigger;
      return (await h.app.routerTools.startTask({
        sessionId: "router",
        runId: "test",
        toolCallId: `start-${trigger.id}`,
        triggerIds: [trigger.id],
        definition: "plan",
        objective,
      })).taskId;
    };
    const submit = (taskId: string, runId: string, toolCallId: string) =>
      h.app.workerControls.submitResult({
        taskId,
        sessionId: taskId,
        runId,
        toolCallId,
        outcome: "completed",
        notice: "Done",
        summary: "Done",
      });

    const busyTaskId = await start("Blocked by command");
    const busySession = await h.app.sessions.ensureSession(busyTaskId);
    const busyRun = await h.app.store.runs.create(busySession.id);
    const operation = await h.app.store.operations.insert({
      taskId: busyTaskId,
      cmd: "blocking",
    });
    const blocked = await submit(busyTaskId, busyRun.id, "blocked-once");
    assert.equal(blocked.ok, false);
    assert.notEqual((await h.app.store.tasks.get(busyTaskId))!.status, "completed");
    assert.equal(
      (await h.app.events.list(busyTaskId)).filter(
        (event) => event.kind === "error" && event.summary.includes(operation.id),
      ).length,
      1,
    );
    assert.equal(
      (await submit(busyTaskId, busyRun.id, "blocked-once")).ok,
      false,
    );
    assert.equal(
      (await h.app.events.list(busyTaskId)).filter(
        (event) => event.kind === "error" && event.summary.includes(operation.id),
      ).length,
      1,
    );

    const pendingTaskId = await start("Blocked by inbox");
    const pendingSession = await h.app.sessions.ensureSession(pendingTaskId);
    const pendingRun = await h.app.store.runs.create(pendingSession.id);
    assert.equal(
      (await submit(pendingTaskId, pendingRun.id, "blocked-inbox")).ok,
      false,
    );
    assert.ok(
      (await h.app.events.list(pendingTaskId)).some(
        (event) =>
          event.kind === "error" && event.summary.includes("输入待处理"),
      ),
    );
  } finally {
    await h.close();
  }
});

it("registers workspace artifacts when a run is aborted", async () => {
  const h = await temporaryApp();
  try {
    const trigger = (await h.app.submitConsole({ text: "Aborted run" })).trigger;
    const id = (await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "test",
      toolCallId: "start-aborted",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Aborted run",
    })).taskId;
    const task = (await h.app.store.tasks.get(id))!;
    mkdirSync(task.workspacePath, { recursive: true });
    writeFileSync(join(task.workspacePath, "partial-deliverable.md"), "partial work");

    const pending = await h.app.store.inbox.listPending(id);
    await h.app.store.inbox.markDone(pending.map((item) => item.id));
    const session = await h.app.sessions.ensureSession(id);
    const run = await h.app.store.runs.create(session.id);
    await h.app.store.runs.transition(run.id, "pending", "submitted");
    await h.app.store.runs.transition(run.id, "submitted", "aborted");

    await h.app.workerLoop.tick(id);

    const settled = (await h.app.store.tasks.get(id))!;
    assert.equal(settled.status, "failed");
    assert.match(settled.result!.summary, /任务执行被中断/);
    assert.deepEqual(settled.result!.artifacts, ["partial-deliverable.md"]);
    assert.ok(
      (await h.app.events.list(id)).some(
        (event) =>
          event.kind === "continuation" &&
          event.summary.includes("成果物") &&
          (event.payload as { cause?: string } | null)?.cause === "aborted",
      ),
    );
  } finally {
    await h.close();
  }
});
