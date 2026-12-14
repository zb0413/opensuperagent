import { it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { ChatTool } from "../src/llm/types.js";
import type { Task } from "../src/types.js";
import { temporaryApp } from "./helpers/harness.js";
import { pizzaHarness } from "./helpers/pizza.js";
import { currentClient } from "../src/storage/client.js";

it("exposes Router and Watchdog function tools through Pizza with separate permissions", async () => {
  let round = 0;
  let taskId: string;
  const h = await pizzaHarness(() => {
    switch (++round) {
      case 1:
        return { calls: [{ name: "list_tasks", args: {}, id: "router-list" }] };
      case 3:
        return { calls: [
          { name: "read_task", args: { taskId }, id: "watchdog-read" },
          { name: "stop_task", args: { taskId }, id: "watchdog-stop" },
          { name: "cli", args: { command: "pwd" }, id: "watchdog-cli" },
        ] };
      default:
        return { text: "Tools verified" };
    }
  });
  const memoryTools = new Set([
    "memory_save",
    "memory_recall",
    "memory_delete",
    "memory_decision_save",
    "memory_pitfall_save",
  ]);
  const toolNames = (request: { tools: ChatTool[] }) =>
    request.tools
      .map((tool) => tool.function.name)
      .filter((name) => !memoryTools.has(name))
      .sort();
  const toolResults = async (owner: string) => (await h.app.events.list(owner))
    .filter((event) => event.kind === "tool_result")
    .map((event) => event.payload as { toolCallId: string; isError: boolean; result: unknown });
  try {
    await h.app.submitConsole({ text: "Inspect tasks" });
    assert.equal(await h.app.routerLoop.tick(), true);
    assert.deepEqual(toolNames(h.requests[0]), [
      "list_tasks", "read_task", "read_trigger", "reply", "send_to_task", "start_task", "stop_task",
    ]);
    assert.deepEqual((await toolResults("router")).find((result) => result.toolCallId === "router-list")?.result, []);

    const { app } = h;
    app.config.supervisor.stall_after_sec = 60;
    const task = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "stalled task",
      definition: (await app.store.catalog.getDefinition("coding"))!,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "stalled"),
      status: "waiting",
    });
    taskId = task.id;
    const old = new Date(Date.now() - 120_000).toISOString();
    await currentClient().task.updateMany({
      where: { id: taskId },
      data: { updatedAt: old },
    });

    assert.equal(await app.watchdogLoop.tick(), true);
    assert.deepEqual(toolNames(h.requests[2]), ["list_tasks", "read_task", "read_trigger"]);
    const outputs = await toolResults("watchdog");
    const read = outputs.find((result) => result.toolCallId === "watchdog-read");
    assert.equal(read?.isError, false);
    assert.equal((read?.result as Task | undefined)?.id, taskId);
    assert.equal(outputs.find((result) => result.toolCallId === "watchdog-stop")?.isError, true);
    assert.equal(outputs.find((result) => result.toolCallId === "watchdog-cli")?.isError, true);
    assert.equal((await app.store.tasks.get(taskId))?.status, "waiting");
  } finally {
    await h.close();
  }
});

it("escalates a stalled waiting Task to a read-only Watchdog run", async () => {
  const h = await temporaryApp();
  const { app } = h;
  app.config.supervisor.stall_after_sec = 60;
  try {
    const def = (await app.store.catalog.getDefinition("coding"))!;
    const task = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "stalled task",
      definition: def,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "stalled"),
      status: "waiting",
    });
    const old = new Date(Date.now() - 120_000).toISOString();
    await currentClient().task.updateMany({
      where: { id: task.id },
      data: { updatedAt: old },
    });

    const first = await app.watchdogLoop.tick();
    assert.equal(first, true);

    const externalId = `stall:${task.id}:${old}`;
    const trigger = await app.store.triggers.findByExternal("watchdog", externalId);
    assert.ok(trigger);
    assert.equal((await app.store.inbox.listPending("watchdog")).length, 0);
    assert.ok(
      (await app.events.list("system")).some((event) => event.kind === "watchdog"),
    );
    assert.ok(
      (await app.events.list("watchdog")).some((event) => event.kind === "assistant"),
    );

    assert.ok(
      (await app.events.list("watchdog"))
        .some((event) => event.summary.includes(task.id)),
    );

    const progressed = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "recent progress",
      definition: def,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "progressed"),
      status: "waiting",
    });
    await currentClient().task.updateMany({
      where: { id: progressed.id },
      data: { updatedAt: old },
    });
    app.events.emit({
      scope: progressed.id,
      kind: "progress",
      summary: "task is still active",
    });

    const terminal = await app.store.tasks.insert({
      ownerId: "owner",
      objective: "terminal",
      definition: def,
      originTriggerId: "fixture",
      workspacePath: join(h.dir, "terminal"),
      status: "completed",
    });
    await currentClient().task.updateMany({
      where: { id: terminal.id },
      data: { updatedAt: old },
    });

    const second = await app.watchdogLoop.tick();
    assert.equal(second, false);
    const count = await currentClient().trigger.count({ where: { source: "watchdog" } });
    assert.equal(count, 1);
  } finally {
    await h.close();
  }
});

it("escalates a stalled active Task but skips active work that is still in progress", async () => {
  const h = await temporaryApp();
  const { app } = h;
  app.config.supervisor.stall_after_sec = 60;
  try {
    const def = (await app.store.catalog.getDefinition("coding"))!;
    const old = new Date(Date.now() - 120_000).toISOString();
    const insertActive = async (name: string) => {
      const task = await app.store.tasks.insert({
        ownerId: "owner",
        objective: name,
        definition: def,
        originTriggerId: "fixture",
        workspacePath: join(h.dir, name),
        status: "active",
      });
      await currentClient().task.updateMany({
        where: { id: task.id },
        data: { updatedAt: old },
      });
      return task.id;
    };

    const stalled = await insertActive("active-stalled");
    const running = await insertActive("active-running");
    const session = await app.sessions.ensureSession(running);
    const run = await app.store.runs.create(session.id);
    await app.store.runs.transition(run.id, "pending", "submitted");
    const withOperation = await insertActive("active-operation");
    await app.store.operations.insert({
      taskId: withOperation,
      cmd: "blocking",
    });

    assert.equal(await app.watchdogLoop.tick(), true);
    assert.ok(
      await app.store.triggers.findByExternal(
        "watchdog",
        `stall:${stalled}:${old}`,
      ),
    );
    assert.equal(
      await app.store.triggers.findByExternal(
        "watchdog",
        `stall:${running}:${old}`,
      ),
      null,
    );
    assert.equal(
      await app.store.triggers.findByExternal(
        "watchdog",
        `stall:${withOperation}:${old}`,
      ),
      null,
    );
  } finally {
    await h.close();
  }
});
