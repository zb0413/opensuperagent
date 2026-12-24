import { it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pizzaHarness, submitResultCall } from "./helpers/pizza.js";
import { setFixtureTeams } from "./helpers/harness.js";
import { currentClient } from "../src/storage/client.js";
import { AgentMemoryService } from "../src/memory/service.js";

it("uses the actual Pizza SDK with persistent run receipts and complete tool telemetry", async () => {
  let calls = 0;
  const h = await pizzaHarness(() =>
    ++calls === 1
      ? {
          calls: [
            {
              name: "cli",
              args: { command: "_skill load --name test-driven-fix" },
            },
          ],
        }
      : { text: "Skill loaded" },
  );
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    assert.equal(h.app.engineMode, "pizza");
    const prompt = (await h.app.events.list(id)).find(event => event.kind === "prompt");
    assert.deepEqual((prompt?.payload as { resolvedModel?: unknown })?.resolvedModel, { provider: "probe", id: h.requests[0].model });
    const tool = (await h.app.events.list(id))
      .find((e) => e.kind === "tool" && e.summary === "cli");
    assert.equal((tool?.payload as any)?.args?.command, "_skill load --name test-driven-fix");
    const result = (await h.app.events.list(id)).find((e) => e.kind === "tool_result");
    assert.equal((result?.payload as any)?.details?.command?.name, "_skill");
    assert.match(JSON.stringify((result?.payload as any)?.result), /test-driven-fix/);
    const session = (await h.app.store.sessions.getByOwner(id))!;
    const db = new DatabaseSync(session.eventsPath, { readOnly: true });
    try {
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) n FROM events WHERE type='USER_MESSAGE' AND idempotency_key LIKE 'run:%'",
          )
          .get()!.n,
        1,
      );
    } finally {
      db.close();
    }
  } finally {
    await h.close();
  }
});

it("refreshes the model for the next Run on the same Pizza session after abort", async () => {
  const h = await pizzaHarness(() => ({ text: "Waiting for input" }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    await h.app.sessions.get(id)!.abort("steer");
    await h.app.settings.saveRouting({
      router: { providerId: "probe", model: "router" },
      worker: { providerId: "probe", model: "worker-b" },
      profiles: {},
    });
    await h.app.submitConsole({ taskId: id, text: "Continue after steering" });
    await h.app.workerLoop.tick(id);
    assert.equal(h.requests.at(-1).model, "worker-b");
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
  } finally {
    await h.close();
  }
});

it("resubmits an unreceived Run with the same ID instead of wedging accepted inputs", async () => {
  const h = await pizzaHarness(() => ({ text: "Recovered" }));
  try {
    const id = await h.task();
    const batch = (await h.app.sessions.beginRun(
      id,
      () => "Submission that never reached Pizza",
    ))!;
    await h.app.store.runs.transition(batch.run.id, "pending", "submitted");
    assert.equal(await h.app.sessions.recoverIncomplete(), 1);
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.runs.get(batch.run.id))!.status, "completed");
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
    assert.equal(h.requests.length, 1);
  } finally {
    await h.close();
  }
});

it("reconciles a completed Pizza receipt without replaying a model request", async () => {
  const h = await pizzaHarness(() => ({ text: "Finished" }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    const session = (await h.app.store.sessions.getByOwner(id))!;
    const run = (await currentClient().run.findFirst({ where: { sessionId: session.id } }))!;
    await currentClient().run.updateMany({
      where: { id: run.id },
      data: { status: "submitted" },
    });
    await currentClient().inbox.updateMany({
      where: { runId: run.id },
      data: { status: "accepted" },
    });
    await h.app.sessions.closeAll();
    await h.app.sessions.recoverIncomplete();
    assert.equal((await h.app.store.runs.get(String(run.id)))!.status, "completed");
    // The text-only turn queued a result follow-up, not a replay of its original input.
    const followups = await h.app.store.inbox.listPending(id);
    assert.equal(followups.length, 1);
    assert.equal((await h.app.store.triggers.get(followups[0]!.triggerId))!.externalId, `worker-result:${String(run.id)}:1`);
    assert.equal((await h.app.store.inbox.listAccepted(String(run.id))).length, 0);
    assert.equal(h.requests.length, 1);
  } finally {
    await h.close();
  }
});

it("recovers an actual SIGKILL between a file side effect and Pizza's tool receipt", async (t) => {
  if (process.platform === "win32") {
    t.skip("SIGKILL propagation requires a POSIX test shell");
    return;
  }
  const { spawn } = await import("node:child_process");
  const { writeFileSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  let count = 0;
  let victimPid = 0;
  const crashCommand = () =>
    process.platform === "win32"
      ? `node -e "require('node:fs').writeFileSync('once.txt','EXACTLY_ONCE');require('node:process').kill(${victimPid},'SIGKILL')"`
      : `printf EXACTLY_ONCE > once.txt; kill -KILL ${victimPid}`;
  const h = await pizzaHarness(() => {
    count++;
    if (count === 1)
      return {
        calls: [
          {
            name: "cli",
            id: "crash-write",
            args: { command: crashCommand() },
          },
        ],
      };
    if (count === 2)
      return {
        calls: [
          { name: "cli", id: "read-recovered", args: { command: "_read once.txt --anchors none" } },
        ],
      };
    return {
      calls: [
        submitResultCall({
            outcome: "completed",
            notice: "Recovered",
            summary: "Read the existing file; no repeated write",
          }, "finish-recovered"),
      ],
    };
  });
  try {
    const id = await h.task();
    const configPath = join(h.dir, "child-config.json");
    writeFileSync(configPath, JSON.stringify(h.config));
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "test/helpers/pizza-crash-child.ts", configPath, id],
      { stdio: "ignore" },
    );
    victimPid = child.pid ?? 0;
    const exited = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", (code, signal) => resolve({ code, signal }));
    });
    if (process.platform === "win32") {
      assert.notEqual(exited.code, 0);
      assert.notEqual(exited.code, 2);
    } else {
      assert.equal(exited.signal, "SIGKILL");
    }
    assert.equal(
      readFileSync(join(h.app.paths.workspace(id), "once.txt"), "utf8"),
      "EXACTLY_ONCE",
    );
    const oldRun = (await h.app.store.runs.listIncomplete())[0]!;
    assert.equal(oldRun.status, "submitted");
    await h.app.sessions.recoverIncomplete();
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
    assert.equal((await h.app.store.runs.get(oldRun.id))!.status, "failed");
    assert.equal(count, 3);
    const db = new DatabaseSync(
      (await h.app.store.sessions.getByOwner(id))!.eventsPath,
      { readOnly: true },
    );
    try {
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) n FROM events WHERE type='USER_MESSAGE' AND idempotency_key LIKE 'run:%'",
          )
          .get()!.n,
        2,
      );
      const recovered = db
        .prepare(
          "SELECT payload_json FROM events WHERE type='TOOL_EXECUTION_END'",
        )
        .all()
        .map((row) => JSON.parse(String(row.payload_json)))
        .find((row) => row.tool_call_id === "crash-write");
      assert.equal(recovered.is_error, true);
      assert.equal(
        db
          .prepare(
            "SELECT COUNT(*) n FROM events WHERE type='TOOL_EXECUTION_START' AND json_extract(payload_json,'$.tool_call_id')='crash-write'",
          )
          .get()!.n,
        1,
      );
    } finally {
      db.close();
    }
  } finally {
    await h.close();
  }
});

it("keeps pre-existing server operations in scheduling rather than delegating them to native tools", async () => {
  const h = await pizzaHarness(() => ({
    calls: [
      {
        name: "cli",
        args: { command: "_write should-not-exist.txt --content busy" },
      },
    ],
  }));
  let operationId = "";
  try {
    const id = await h.task();
    const task = (await h.app.store.tasks.get(id))!;
    operationId = (await h.app.runner.startBackground({
      taskId: id,
      cwd: task.workspacePath,
      cmd: "node -e setTimeout(()=>{},30000)",
    })).id;
    assert.equal(await h.app.workerLoop.tick(id), false);
    assert.equal(h.requests.length, 0, "an existing server operation blocks scheduling before any model call");
    assert.ok((await h.app.store.inbox.listPending(id)).length);
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
    const { existsSync } = await import("node:fs");
    assert.equal(
      existsSync(task.workspacePath + "/should-not-exist.txt"),
      false,
    );
  } finally {
    if (operationId) {
      await h.app.runner.stop(operationId);
      const { eventually } = await import("./helpers/harness.js");
      const { existsSync } = await import("node:fs");
      await eventually(() =>
        existsSync(h.app.paths.operationDir(operationId) + "/result.json"),
      );
    }
    await h.close();
  }
});

it("persists memory tool calls and injects workspace memories", async () => {
  let calls = 0;
  const h = await pizzaHarness(() => {
    calls += 1;
    if (calls === 1)
      return {
        calls: [
          {
            name: "memory_save",
            id: "memory-save",
            args: {
              key: "pizza.memory",
              title: "Pizza memory",
              content: "Deployment uses port 8080",
              importance: 8,
            },
          },
        ],
      };
    return {
      calls: [
        submitResultCall(
          {
            outcome: "completed",
            notice: "Memory saved",
            summary: "Memory tool verified",
          },
          "memory-finish",
        ),
      ],
    };
  });
  try {
    const id = await h.task();
    const task = (await h.app.store.tasks.get(id))!;
    const memory = new AgentMemoryService(h.app.store.agentMemories);
    await memory.save({
      workspaceKey: task.workspacePath,
      key: "seed.memory",
      title: "Seed memory",
      content: "Seeded workspace fact",
      source: "test",
      importance: 7,
    });
    await memory.saveDecision({
      workspaceKey: task.workspacePath,
      topic: "runtime",
      decision: "Pizza keeps the staging URL",
    });

    await h.app.workerLoop.tick(id);
    const names = h.requests[0].tools.map((t: any) => t.function.name);
    assert.ok(names.includes("memory_save"));
    assert.ok(names.includes("memory_decision_save"));
    assert.ok(names.includes("memory_pitfall_save"));
    assert.equal(
      (
        await h.app.store.agentMemories.getByKey(
          memory.resolveWorkspaceKey(task.workspacePath),
          "pizza.memory",
        )
      )?.content,
      "Deployment uses port 8080",
    );
    assert.match(JSON.stringify(h.requests[0].messages), /Seeded workspace fact/);
    assert.match(JSON.stringify(h.requests[0].messages), /Workspace memory/);
    assert.match(JSON.stringify(h.requests[0].messages), /## Active decisions/);
    assert.match(JSON.stringify(h.requests[0].messages), /Pizza keeps the staging URL/);
  } finally {
    await h.close();
  }
});

it("rejects invalid native CLI arguments before writes and only exposes native CLI", async () => {
  let calls = 0;
  const h = await pizzaHarness(() =>
    ++calls === 1
      ? { calls: [{ name: "cli", args: { command: "_write bad.txt --content forbidden", timeout: "invalid" } }] }
      : { text: "Invalid arguments handled" },
  );
  try {
    const id = await h.task("docs");
    await h.app.workerLoop.tick(id);
    const names = h.requests[0].tools.map((t: any) => t.function.name);
    assert.deepEqual(
      names.filter(
        (name: string) =>
          !name.startsWith("memory_"),
      ),
      ["cli"],
    );
    assert.ok(names.includes("memory_save"));
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(h.app.paths.workspace(id) + "/bad.txt"), false);
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
  } finally {
    await h.close();
  }
});

it("aborts an in-flight SDK model request and accepts a later Run on that session", async () => {
  const { deferred, eventually } = await import("./helpers/harness.js");
  const gate = deferred();
  let held = false;
  const h = await pizzaHarness(async () => {
    if (!held) {
      held = true;
      await gate.promise;
      return;
    }
    return { text: "Resumed successfully" };
  });
  try {
    const id = await h.task();
    const first = h.app.workerLoop.tick(id);
    await eventually(() => held);
    await h.app.sessions.get(id)!.abort("steer");
    await first;
    await h.app.submitConsole({ taskId: id, text: "Follow-up after abort" });
    await h.app.workerLoop.tick(id);
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
    assert.equal(h.requests.length, 2);
    const statuses = (await currentClient().run.findMany({
      where: { sessionId: (await h.app.store.sessions.getByOwner(id))!.id },
      orderBy: { createdAt: "asc" },
      select: { status: true },
    })).map((r) => r.status);
    assert.deepEqual(statuses, ["aborted", "completed"]);
  } finally {
    gate.resolve();
    await h.close();
  }
});

it("resets the per-Run call budget after an exhausted Pizza turn", async () => {
  let round = 0;
  let exhausted = false;
  const h = await pizzaHarness(() =>
    exhausted
      ? { text: "New Run within budget" }
      : {
          calls: [
            // Distinct args per round so Pizza's identical-call loop guard
            // stays out of the way and the Run reaches our call budget.
            { name: "cli", args: { command: `_read missing-${++round}.txt` } },
          ],
        },
  );
  try {
    const id = await h.task();
    await assert.rejects(h.app.workerLoop.tick(id), /budget exceeded/);
    const sent = h.requests.length;
    exhausted = true;
    await h.app.submitConsole({ taskId: id, text: "New independent turn" });
    await h.app.workerLoop.tick(id);
    assert.ok(h.requests.length > sent);
    assert.equal((await h.app.store.runs.listIncomplete()).length, 0);
  } finally {
    await h.close();
  }
});

it("honors the configured per-Run model-call budget", async () => {
  let round = 0;
  const h = await pizzaHarness(
    () => ({
      calls: [
        { name: "cli", args: { command: `_read missing-${++round}.txt` } },
      ],
    }),
    (config) => {
      setFixtureTeams(config, ["plan"]);
      config.worker.max_calls = 2;
    },
  );
  try {
    const id = await h.task();
    await assert.rejects(
      h.app.workerLoop.tick(id),
      /Model call budget exceeded \(2\)/,
    );
    assert.equal(h.requests.length, 2);
  } finally {
    await h.close();
  }
});

it("persists completed work as artifacts when the budget is exhausted", async () => {
  let round = 0;
  const h = await pizzaHarness(
    () => ({
      calls: [
        { name: "cli", args: { command: `_read missing-${++round}.txt` } },
      ],
    }),
    (config) => {
      setFixtureTeams(config, ["plan"]);
      config.worker.max_calls = 1;
    },
  );
  try {
    const id = await h.task();
    const task = (await h.app.store.tasks.get(id))!;
    mkdirSync(join(task.workspacePath, "docs"), { recursive: true });
    writeFileSync(
      join(task.workspacePath, "docs", "partial-findings.md"),
      "completed before budget exhaustion",
    );
    await assert.rejects(h.app.workerLoop.tick(id), /budget exceeded/);
    const settled = (await h.app.store.tasks.get(id))!;
    assert.equal(settled.status, "failed");
    assert.ok(settled.result?.artifacts?.includes("docs/partial-findings.md"));
    assert.match(settled.result!.summary, /模型调用预算已用尽/);
    assert.equal(
      readFileSync(
        join(settled.workspacePath, "docs", "partial-findings.md"),
        "utf8",
      ),
      "completed before budget exhaustion",
    );
  } finally {
    await h.close();
  }
});

it("restores Pizza conversation context from disk and keeps other Tasks isolated", async () => {
  const h = await pizzaHarness(() => ({ text: "Context acknowledged" }));
  try {
    const a = await h.task("plan", "TASK_A_PRIVATE_MARKER");
    await h.app.workerLoop.tick(a);
    const b = await h.task("plan", "TASK_B_PRIVATE_MARKER");
    await h.app.workerLoop.tick(b);
    assert.ok(
      !JSON.stringify(h.requests.at(-1).messages).includes(
        "TASK_A_PRIVATE_MARKER",
      ),
    );
    await h.app.sessions.closeAll();
    await h.app.submitConsole({
      taskId: a,
      text: "Continue the earlier conversation",
    });
    await h.app.workerLoop.tick(a);
    const context = JSON.stringify(h.requests.at(-1).messages);
    assert.ok(
      context.includes("TASK_A_PRIVATE_MARKER") &&
        context.includes("Context acknowledged"),
    );
    assert.ok(!context.includes("TASK_B_PRIVATE_MARKER"));
  } finally {
    await h.close();
  }
});

it("rejects a corrupt persisted Pizza session", async () => {
  const { writeFileSync } = await import("node:fs");
  const h = await pizzaHarness(() => ({ text: "Must not reach model" }));
  try {
    const id = await h.task();
    const session = await h.app.sessions.ensureSession(id);
    writeFileSync(session.eventsPath, "corrupt event database");
    await assert.rejects(h.app.sessions.open(id), /database|file is not/i);
    assert.equal(h.requests.length, 0);
  } finally {
    await h.close();
  }
});

it("serializes parallel tools within a Task while keeping every real command result", async () => {
  let calls = 0;
  const h = await pizzaHarness(() =>
    ++calls === 1
      ? {
          calls: [
            {
              name: "cli",
              id: "parallel-one",
              args: { command: "sleep 0.1; printf FIRST" },
            },
            {
              name: "cli",
              id: "parallel-two",
              args: { command: "printf SECOND" },
            },
          ],
        }
      : {
          calls: [
            submitResultCall({
                outcome: "completed",
                notice: "Both done",
                summary: "Two ordered commands verified",
              }, "parallel-finish"),
          ],
        },
  );
  try {
    const id = await h.task();
    const output: string[] = [];
    const unsubscribe = h.app.events.on((event) => {
      if (event.scope !== id || event.kind !== "tool_result") return;
      const payload = event.payload as any;
      if (payload.toolCallId === "parallel-one" || payload.toolCallId === "parallel-two")
        output.push(payload.result.map((block: any) => block.text).join("\n"));
    });
    try {
      await h.app.workerLoop.tick(id);
    } finally {
      unsubscribe();
    }
    assert.deepEqual(output, ["FIRST", "SECOND"]);
    assert.equal((await h.app.store.tasks.get(id))!.status, "completed");
  } finally {
    await h.close();
  }
});

it("releases Pizza's process listeners when short-lived sessions close", async () => {
  const signals = ["exit", "SIGINT", "SIGTERM", "SIGHUP"] as const;
  const before = signals.map((signal) => process.listenerCount(signal));
  const h = await pizzaHarness(() => ({ text: "Done" }));
  try {
    for (let i = 0; i < 3; i++) {
      const id = await h.task();
      await h.app.workerLoop.tick(id);
      await h.app.sessions.closeAll();
    }
    assert.deepEqual(
      signals.map((signal) => process.listenerCount(signal)),
      before,
    );
  } finally {
    await h.close();
  }
});

it("uses Pizza's native Anthropic streaming protocol and application tools", async () => {
  let requests = 0;
  const h = await pizzaHarness((body, res) => {
    requests++;
    assert.equal(body.model, "claude-fixture");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (type: string, payload: unknown) =>
      res.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...(payload as object) })}\n\n`,
      );
    send("message_start", {
      message: {
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    });
    if (requests === 1) {
      send("content_block_start", {
        index: 0,
        content_block: {
          type: "tool_use",
          id: "anthropic-write",
          name: "cli",
          input: {},
        },
      });
      send("content_block_delta", {
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify({
            command: "_write anthropic.txt --content ANTHROPIC_OK",
          }),
        },
      });
    } else {
      send("content_block_start", {
        index: 0,
        content_block: { type: "text", text: "" },
      });
      send("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "File verified" },
      });
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: {
        stop_reason: requests === 1 ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 10 },
    });
    send("message_stop", {});
    res.end();
  });
  try {
    await h.app.settings.saveProvider({
      id: "anthropic",
      name: "Anthropic",
      protocol: "anthropic",
      baseUrl: h.remote.url,
      apiKey: "anthropic-fixture-key",
      models: ["claude-fixture"],
    });
    await h.app.settings.saveRouting({
      router: { providerId: "probe", model: "router" },
      worker: { providerId: "anthropic", model: "claude-fixture" },
      profiles: {},
    });
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    const { readFileSync } = await import("node:fs");
    assert.equal(
      readFileSync(h.app.paths.workspace(id) + "/anthropic.txt", "utf8"),
      "ANTHROPIC_OK",
    );
    assert.equal(requests, 2);
    assert.equal(h.app.engineMode, "pizza");
  } finally {
    await h.close();
  }
});

it("rotates credentials for the next Run without recreating the Pizza session", async () => {
  const h = await pizzaHarness(() => ({ text: "Authorized" }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    await h.app.settings.saveProvider({
      id: "probe",
      name: "Probe",
      baseUrl: h.remote.url,
      apiKey: "rotated-fixture-key",
      models: ["router", "worker-a"],
    });
    await h.app.submitConsole({ taskId: id, text: "Use rotated credentials" });
    await h.app.workerLoop.tick(id);
    assert.equal(h.headers[0]?.authorization, "Bearer probe-secret");
    assert.equal(h.headers.at(-1)?.authorization, "Bearer rotated-fixture-key");
  } finally {
    await h.close();
  }
});

it("keeps a truncated SDK turn non-blocking and records a warning when reconciling its durable completion", async () => {
  const h = await pizzaHarness(() => ({
    text: "Truncated",
    finishReason: "length",
  }));
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    const warning = (await h.app.events.list(id)).find((event) => event.kind === "warning");
    assert.ok(warning, "expected a task-scoped warning event");
    assert.match(warning.summary, /Model response length limit reached/);
    assert.equal((warning.payload as { reason?: string }).reason, "response_length");
    const session = (await h.app.store.sessions.getByOwner(id))!;
    const run = (await currentClient().run.findFirst({ where: { sessionId: session.id } }))!;
    await currentClient().run.updateMany({
      where: { id: run.id },
      data: { status: "submitted" },
    });
    await h.app.sessions.closeAll();
    await h.app.sessions.recoverIncomplete();
    assert.equal((await h.app.store.runs.get(String(run.id)))!.status, "completed");
  } finally {
    await h.close();
  }
});

it("replays a malformed model SSE stream without failing the Task or handing off", async () => {
  let workerCalls = 0;
  const workerBodies: unknown[] = [];
  const h = await pizzaHarness((body, res) => {
    if (body.model !== "worker-a") return { text: "router ok" };
    workerBodies.push(body);
    workerCalls += 1;
    if (workerCalls === 1) {
      // First attempt delivers one valid chunk and then a malformed frame with
      // no terminal marker; the guard must discard it and replay the request.
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        'data: {"id":"completion","object":"chat.completion.chunk","created":1,"model":"fixture","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
      );
      res.end('data: {"id":"completion", broken\n\n');
      return;
    }
    if (workerCalls === 2) {
      return {
        calls: [
          {
            name: "cli",
            id: "write-once",
            args: { command: "_write malformed-sse.txt --content ONCE" },
          },
        ],
      };
    }
    return {
      calls: [
        submitResultCall(
          {
            outcome: "completed",
            notice: "Recovered after retry",
            summary: "Malformed SSE replay recovered",
          },
          "malformed-sse-finish",
        ),
      ],
    };
  });
  try {
    const id = await h.task();
    await h.app.workerLoop.tick(id);
    assert.equal(workerCalls, 3);
    assert.deepEqual(workerBodies[0], workerBodies[1]);
    const { readFileSync } = await import("node:fs");
    assert.equal(
      readFileSync(h.app.paths.workspace(id) + "/malformed-sse.txt", "utf8"),
      "ONCE",
    );
    const task = (await h.app.store.tasks.get(id))!;
    assert.equal(task.status, "completed");
    assert.equal(task.result?.outcome, "completed");
    const events = await h.app.events.list(id);
    const warning = events.find(
      (event) =>
        event.kind === "warning" &&
        (event.payload as { reason?: string } | null)?.reason === "malformed_sse_retry",
    );
    assert.ok(warning, "expected a malformed_sse_retry warning event");
    assert.equal(events.some((event) => event.kind === "error"), false);
    const session = (await h.app.store.sessions.getByOwner(id))!;
    const runs = await currentClient().run.findMany({
      where: { sessionId: session.id },
    });
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, "completed");
    assert.equal(
      events.some(
        (event) =>
          event.kind === "handoff" ||
          event.kind === "handoff.routed" ||
          event.kind === "run_failed",
      ),
      false,
    );
  } finally {
    await h.close();
  }
});
