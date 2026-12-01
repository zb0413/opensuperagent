import { it } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pizzaHarness, submitResultCall } from "./helpers/pizza.js";
import { currentClient } from "../src/storage/client.js";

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

it("marks interrupted model execution failed and allows an explicit retry in the same workspace", async () => {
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
    await assert.rejects(h.app.workerLoop.tick(id), /length limit/);
    assert.equal((await h.app.store.tasks.get(id))!.status, "failed");
    assert.ok((await h.app.store.tasks.get(id))!.result?.summary);
    retry = true;
    const message = await h.app.submitConsole({
      taskId: id,
      text: "Retry this task",
    });
    assert.deepEqual(message.decision, { kind: "task", taskId: id });
    assert.equal((await h.app.store.tasks.get(id))!.status, "pending");
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal((await h.app.store.tasks.get(id))!.workspacePath, workspace);
    assert.equal(h.requests.length, 2);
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
    const def = (await h.app.store.catalog.getDefinition("coding"))!;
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
