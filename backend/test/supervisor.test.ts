import { it } from "node:test";
import assert from "node:assert/strict";
import { temporaryApp } from "./helpers/harness.js";
import { currentClient } from "../src/storage/client.js";

process.env.DEFAULT_AGENT_TYPE ??= "pizza";

async function submittedRun(h: Awaited<ReturnType<typeof temporaryApp>>, owner: string) {
  const session = await h.app.sessions.ensureSession(owner);
  const run = await h.app.store.runs.create(session.id);
  await h.app.store.runs.transition(run.id, "pending", "submitted");
  return run;
}

function oldTimestamp(): string {
  return new Date(Date.now() - 120_000).toISOString();
}

async function ageRun(runId: string) {
  const old = oldTimestamp();
  await currentClient().run.update({
    where: { id: runId },
    data: { createdAt: old, updatedAt: old },
  });
}

async function ageJournal(owner: string) {
  await currentClient().journal.updateMany({
    where: { scope: owner },
    data: { createdAt: oldTimestamp() },
  });
}

it("keeps a run with recent activity alive even when it was created long ago", async () => {
  const h = await temporaryApp(undefined, (config) => {
    config.supervisor.max_turn_duration_sec = 1;
  });
  try {
    const owner = "task_supervisor_heartbeat";
    const run = await submittedRun(h, owner);
    await ageRun(run.id);
    h.app.events.emit({
      scope: owner,
      kind: "assistant",
      summary: "recent progress",
    });

    await h.app.supervisor.check();

    assert.equal((await h.app.store.runs.get(run.id))!.status, "submitted");
  } finally {
    await h.close();
  }
});

it("aborts a run after idle timeout measured from the last activity", async () => {
  const h = await temporaryApp(undefined, (config) => {
    config.supervisor.max_turn_duration_sec = 1;
  });
  try {
    const owner = "task_supervisor_idle";
    const run = await submittedRun(h, owner);
    await ageRun(run.id);

    await h.app.supervisor.check();

    assert.equal((await h.app.store.runs.get(run.id))!.status, "aborted");
    assert.ok(
      (await h.app.events.list(owner)).some(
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

it("pauses the run timeout while a shell command is active", async () => {
  const h = await temporaryApp(undefined, (config) => {
    config.supervisor.max_turn_duration_sec = 1;
  });
  try {
    const trigger = (await h.app.submitConsole({ text: "Supervision operation" })).trigger;
    const owner = (await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "test",
      toolCallId: "start-operation",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Supervision operation",
    })).taskId;
    const run = await submittedRun(h, owner);
    await ageRun(run.id);
    const operation = await h.app.store.operations.insert({
      taskId: owner,
      cmd: "long running build",
    });
    await ageJournal(owner);

    await h.app.supervisor.check();
    assert.equal((await h.app.store.runs.get(run.id))!.status, "submitted");

    await h.app.store.operations.finish(operation.id, ["pending", "running"], "succeeded", 0);
    await h.app.supervisor.check();
    assert.equal((await h.app.store.runs.get(run.id))!.status, "aborted");
  } finally {
    await h.close();
  }
});
