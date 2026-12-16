import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { ApiServer } from "../src/api/server.js";
import { App } from "../src/app.js";
import { importSeed } from "../src/catalog/index.js";
import { loadConfig } from "../src/config.js";
import { readTriggerPayload } from "../src/ingress/text.js";
import { removeTempDir, setFixtureTeams } from "./helpers/harness.js";
import { createFixtureFacadeFactory } from "./helpers/fixture-session.js";
import type { FacadeFactory } from "../src/session/manager.js";

async function dispatchHandoff(app: App, triggerId: string) {
  return app.routerTools.startTask({
    sessionId: "router",
    toolCallId: `handoff-dispatch:${triggerId}`,
    runId: `handoff-dispatch:${triggerId}`,
    triggerIds: [triggerId],
    definition: "plan",
    objective: "continue the handoff",
  });
}

async function goalHarness(configure?: (config: ReturnType<typeof loadConfig>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "osa-goals-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.console.listen = "127.0.0.1:0";
  configure?.(config);
  const app = await App.create(config, { legacyLlm: null });
  await importSeed(app.store, resolve("teams/developer"));
  const api = new ApiServer(app);
  await api.start();
  return {
    app,
    api,
    dir,
    request(path: string, body?: unknown) {
      return fetch(api.url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    async close() {
      await api.stop();
      await app.stop();
      await removeTempDir(dir);
    },
  };
}

/** Harness with a configured model facade so goals reserve a Task synchronously. */
async function llmGoalHarness(
  configure?: (config: ReturnType<typeof loadConfig>) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), "osa-reserve-"));
  const config = loadConfig(resolve("config.example.yaml"));
  config.instance.data_root = dir;
  config.console.listen = "127.0.0.1:0";
  setFixtureTeams(config, ["plan"]);
  configure?.(config);
  let fixture: FacadeFactory;
  const app = await App.create(config, {
    legacyLlm: null,
    testFacadeFactory: (opts) => fixture(opts),
  });
  fixture = createFixtureFacadeFactory({
    store: app.store,
    routerTools: app.routerTools,
    workerControls: app.workerControls,
    events: app.events,
  });
  await importSeed(app.store, resolve("teams/developer"));
  const api = new ApiServer(app);
  await api.start();
  return {
    app,
    api,
    dir,
    request(path: string, body?: unknown) {
      return fetch(api.url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    async close() {
      await api.stop();
      await app.stop();
      await removeTempDir(dir);
    },
  };
}

async function sseReader(response: Response) {
  assert.equal(response.ok, true, `SSE status ${response.status}`);
  assert.ok(response.body, "SSE body missing");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = "";
  return {
    get text() {
      return received;
    },
    async until(marker: string, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (!received.includes(marker)) {
        if (Date.now() > deadline)
          throw new Error(`Timed out waiting for ${marker}`);
        const { value, done } = await reader.read();
        if (done) throw new Error("SSE stream ended");
        received += decoder.decode(value, { stream: true });
      }
      return received;
    },
    async close() {
      await reader.cancel();
    },
  };
}

it("queues a new goal for the router without creating a task", async () => {
  const h = await goalHarness();
  try {
    assert.equal(h.app.agentMode, "unconfigured");

    const response = await h.request("/api/tasks", {
      text: "Write a regression test",
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId?: string;
      decision?: { kind: string };
    };
    assert.ok(body.trigger.id);
    assert.equal(body.taskId, undefined);
    assert.deepEqual(body.decision, { kind: "router" });

    assert.equal((await h.app.store.tasks.list()).length, 0);
    const routerInbox = await h.app.store.inbox.listPending("router");
    assert.equal(routerInbox.length, 1);
    assert.equal(routerInbox[0]!.triggerId, body.trigger.id);

    const journal = await h.app.events.list("router");
    const ingress = journal.find((event) => event.kind === "ingress");
    assert.ok(ingress);
    assert.deepEqual((ingress.payload as { decision?: unknown }).decision, {
      kind: "router",
    });
    assert.ok(
      !journal.some(
        (event) =>
          (event.payload as { taskCreated?: boolean } | null)?.taskCreated === true,
      ),
    );

    await h.app.pump();
    assert.equal((await h.app.store.tasks.list()).length, 0);
  } finally {
    await h.close();
  }
});

it("reserves a pending task synchronously for a configured goal", async () => {
  const h = await llmGoalHarness();
  try {
    assert.equal(h.app.agentMode, "llm");
    const response = await h.request("/api/tasks", { text: "Reserve me" });
    assert.equal(response.status, 201);
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId?: string;
      decision?: { kind: string };
    };
    assert.equal(body.decision?.kind, "router");
    assert.ok(body.taskId, "expected a reserved taskId");

    const tasks = await h.app.store.tasks.list();
    assert.equal(tasks.length, 1);
    const task = tasks[0]!;
    assert.equal(task.id, body.taskId);
    assert.equal(task.status, "pending");
    assert.equal(task.workspacePath, "pending");
    assert.equal(task.definition.id, "pending");
    assert.equal(task.originTriggerId, body.trigger.id);

    const list = (await (
      await h.request("/api/tasks?limit=10")
    ).json()) as TaskListBody;
    assert.equal(list.total, 1);
    assert.equal(list.tasks[0]!.id, task.id);

    const journal = await h.app.events.list(task.id);
    assert.ok(journal.some((event) => event.kind === "task.reserved"));
  } finally {
    await h.close();
  }
});

it("adopts the reserved task through start_task without creating a duplicate", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Adopt me" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };
    const reservedId = body.taskId;

    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "adopt-reserved",
      runId: "test",
      triggerIds: [body.trigger.id],
      definition: "plan",
      objective: "Adopt me",
    });
    assert.equal(started.taskId, reservedId);
    assert.equal(started.created, false);

    const task = (await h.app.store.tasks.get(reservedId))!;
    assert.equal(task.definition.id, "plan");
    assert.notEqual(task.workspacePath, "pending");
    assert.equal((await h.app.store.inbox.listPending(reservedId)).length, 1);
    assert.equal((await h.app.store.tasks.list()).length, 1);
    assert.equal(await h.app.store.tasks.isExecutor(reservedId), true);

    const again = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "adopt-reserved",
      runId: "test",
      triggerIds: [body.trigger.id],
      definition: "plan",
      objective: "Adopt me",
    });
    assert.deepEqual(again, started);
    assert.equal((await h.app.store.tasks.list()).length, 1);

    assert.equal(
      await h.app.store.tasks.transition(reservedId, "pending", "active"),
      true,
    );
    assert.equal((await h.app.store.tasks.get(reservedId))!.status, "active");
  } finally {
    await h.close();
  }
});

it("cancels a reservation the router never dispatches", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Never dispatched" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };
    assert.equal(
      await h.app.store.tasks.cancelIdleReservations([body.trigger.id]),
      1,
    );
    assert.equal((await h.app.store.tasks.get(body.taskId))!.status, "cancelled");
    assert.equal(
      await h.app.store.tasks.cancelIdleReservations([body.trigger.id]),
      0,
    );
  } finally {
    await h.close();
  }
});

it("does not reserve a goal when no worker is enabled", async () => {
  const h = await llmGoalHarness((config) => {
    config.teams = [];
  });
  try {
    const response = await h.request("/api/tasks", { text: "No worker" });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { taskId?: string };
    assert.equal(body.taskId, undefined);
    assert.equal((await h.app.store.tasks.list()).length, 0);
  } finally {
    await h.close();
  }
});

it("hides reservations from Router task inspection and rejects send_to_task", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Hidden reservation" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };

    const routable = await h.app.store.tasks.listRoutableOpen();
    assert.ok(!routable.some((task) => task.id === body.taskId));
    assert.ok(!(await h.app.routerTools.listTasks()).some((t) => t.id === body.taskId));
    assert.equal(await h.app.routerTools.readTask(body.taskId), null);

    await h.app.store.inbox.insertOrGet({
      target: body.taskId,
      triggerId: body.trigger.id,
    });
    assert.equal(await h.app.store.tasks.findTaskForTrigger(body.trigger.id), null);

    const sent = await h.app.routerTools.sendToTask({
      sessionId: "router",
      toolCallId: "reject-reservation",
      runId: "test",
      taskId: body.taskId,
      triggerIds: [body.trigger.id],
    });
    assert.equal(sent.ok, false);
    assert.match(sent.reason ?? "", /start_task/);
  } finally {
    await h.close();
  }
});

it("adopts an inbox-backed reservation during reconciliation instead of cancelling it", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Recover me" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };
    await h.app.store.inbox.insertOrGet({
      target: body.taskId,
      triggerId: body.trigger.id,
    });
    const defs = await h.app.enabledDefinitions();
    assert.ok(defs.length > 0);

    const result = await h.app.routerTools.reconcileReservations({
      triggerIds: [body.trigger.id],
      fallbackDefinition: defs[0]!,
    });
    assert.deepEqual(result.adopted, [body.taskId]);

    const task = (await h.app.store.tasks.get(body.taskId))!;
    assert.notEqual(task.definition.id, "pending");
    assert.notEqual(task.workspacePath, "pending");
    assert.equal(task.status, "pending");
    assert.equal((await h.app.store.inbox.listPending(body.taskId)).length, 1);
  } finally {
    await h.close();
  }
});

it("cancels an idle reservation without any routed inbox", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Idle reservation" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };
    const defs = await h.app.enabledDefinitions();
    const result = await h.app.routerTools.reconcileReservations({
      triggerIds: [body.trigger.id],
      fallbackDefinition: defs[0]!,
    });
    assert.deepEqual(result.cancelled, [body.taskId]);
    assert.equal((await h.app.store.tasks.get(body.taskId))!.status, "cancelled");
  } finally {
    await h.close();
  }
});

it("recovers a cancelled reservation back into a runnable task", async () => {
  const h = await llmGoalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Stuck goal" });
    const body = (await response.json()) as {
      trigger: { id: string };
      taskId: string;
    };
    await h.app.store.inbox.insertOrGet({
      target: body.taskId,
      triggerId: body.trigger.id,
    });
    assert.equal(
      await h.app.store.tasks.transition(body.taskId, "pending", "cancelled"),
      true,
    );

    const result = await h.app.recoverReservations([body.taskId]);
    assert.deepEqual(result.adopted, [body.taskId]);
    const task = (await h.app.store.tasks.get(body.taskId))!;
    assert.equal(task.status, "pending");
    assert.notEqual(task.definition.id, "pending");
    assert.notEqual(task.workspacePath, "pending");

    assert.equal(
      await h.app.store.tasks.transition(body.taskId, "pending", "active"),
      true,
    );
  } finally {
    await h.close();
  }
});

it("lets the router create a task from a queued goal", async () => {
  const h = await goalHarness((config) => {
    setFixtureTeams(config, ["plan"]);
  });
  try {
    const response = await h.request("/api/tasks", { text: "Route this goal" });
    assert.equal(response.status, 201);
    const { trigger } = (await response.json()) as { trigger: { id: string } };
    assert.equal((await h.app.store.tasks.list()).length, 0);

    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "route-goal",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Route this goal",
    });
    assert.equal(started.created, true);
    const task = (await h.app.store.tasks.get(started.taskId))!;
    assert.equal(task.definition.id, "plan");
    assert.equal(task.originTriggerId, trigger.id);
    assert.equal((await h.app.store.inbox.listPending(task.id)).length, 1);

    const again = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "route-goal",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Route this goal",
    });
    assert.deepEqual(again, started);
    assert.equal((await h.app.store.tasks.list()).length, 1);
  } finally {
    await h.close();
  }
});

it("rejects empty goals and still queues goals when no worker is enabled", async () => {
  const h = await goalHarness((config) => {
    config.teams = [];
  });
  try {
    const empty = await h.request("/api/tasks", { text: "   " });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: "text required" });

    const queued = await h.request("/api/tasks", { text: "Blocked goal" });
    assert.equal(queued.status, 201);
    assert.equal((await h.app.store.tasks.list()).length, 0);
    assert.equal((await h.app.store.inbox.listPending("router")).length, 1);
  } finally {
    await h.close();
  }
});

it("broadcasts every task event as journal and tasks over SSE", async () => {
  const h = await goalHarness();
  try {
    const sse = await sseReader(await fetch(h.api.url + "/api/events"));
    try {
      await sse.until("event: ready");
      h.app.events.emit({
        scope: "task-sse",
        kind: "error",
        summary: "task diagnostic",
      });
      await sse.until("event: journal");
      await sse.until("event: tasks");
      assert.match(sse.text, /"summary":"task diagnostic"/);
      assert.match(sse.text, /event: tasks\ndata: \{"at":/);
    } finally {
      await sse.close();
    }
  } finally {
    await h.close();
  }
});

it("accepts admin token on /api/events via Authorization", async () => {
  const h = await goalHarness((config) => {
    config.console.admin_token = "admin-test";
  });
  try {
    assert.equal((await fetch(h.api.url + "/api/events")).status, 401);
    const sse = await sseReader(
      await fetch(h.api.url + "/api/events", {
        headers: {
          Accept: "text/event-stream",
          Authorization: "Bearer admin-test",
        },
      }),
    );
    try {
      await sse.until("event: ready");
    } finally {
      await sse.close();
    }
  } finally {
    await h.close();
  }
});

it("hands off an approved requirements document to a plan task once", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "document the needs" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-test",
      toolCallId: "start-requirements",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "document the needs",
    });
    const source = (await h.app.store.tasks.get(taskId))!;
    writeFileSync(join(source.workspacePath, "requirements.md"), "# Requirements\n- build a thing\n");

    const notReady = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(notReady.status, 409);

    await h.app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "completed", {
      outcome: "completed",
      notice: "Requirements ready",
      summary: "Documented",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
    });

    const response = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(response.status, 201);
    const body = (await response.json()) as {
      triggerId: string;
      traceId: string;
      status: string;
      sourceTaskId: string;
      targetDefinition: string;
      created: boolean;
    };
    assert.equal(body.created, true);
    assert.equal(body.status, "routed");
    assert.equal(body.sourceTaskId, taskId);
    assert.equal(body.targetDefinition, "plan");
    const routed = await dispatchHandoff(h.app, body.triggerId);
    const child = (await h.app.store.tasks.get(routed.taskId))!;
    assert.equal(child.definition.id, "plan");
    assert.notEqual(child.originTriggerId, trigger.id);
    assert.match(child.objective, /build a thing/);
    assert.equal(child.parentTaskId, taskId);
    assert.equal(child.sourceTaskId, taskId);
    assert.equal(child.traceId, body.traceId);
    assert.equal(child.handoffTriggerId, body.triggerId);

    const repeated = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(repeated.status, 200);
    const repeatedBody = (await repeated.json()) as { triggerId: string };
    assert.equal(repeatedBody.triggerId, body.triggerId);
    assert.equal((await h.app.store.tasks.list()).length, 2);

    const missing = await h.request("/api/tasks/does-not-exist/handoff", {});
    assert.equal(missing.status, 404);
  } finally {
    await h.close();
  }
});

it("forwards a waiting requirement task only after the user confirms", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "confirm then forward" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "confirm-forward",
      toolCallId: "start-requirements",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "confirm then forward",
    });
    const source = (await h.app.store.tasks.get(taskId))!;
    writeFileSync(join(source.workspacePath, "requirements.md"), "# Requirements\n- build a thing\n");

    await h.app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "waiting", {
      outcome: "needs_input",
      notice: "Please confirm to forward",
      summary: "Ready",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
    });
    const awaiting = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(awaiting.status, 409);

    await h.app.store.tasks.complete(taskId, ["waiting"], "waiting", {
      outcome: "needs_input",
      notice: "Please confirm to forward",
      summary: "Ready",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
      handoff: {
        targetDefinition: "plan",
        objective: "Implement confirmed requirements",
        artifactTypes: ["requirements-document"],
        relationKind: "handoff",
      },
    });
    const confirmed = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(confirmed.status, 201);
    const body = (await confirmed.json()) as { triggerId: string; targetDefinition: string };
    assert.equal(body.targetDefinition, "plan");
    assert.equal((await h.app.store.tasks.get(taskId))!.status, "completed");

    const repeated = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(repeated.status, 200);
  } finally {
    await h.close();
  }
});

it("rejects handoff without a document artifact or when plan is disabled", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "no document" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-invalid",
      toolCallId: "start-without-artifact",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "no document",
    });
    await h.app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "completed", {
      outcome: "completed",
      notice: "No document",
      summary: "No document",
      artifacts: [],
      artifactTypes: ["requirements-document"],
    });
    const response = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(response.status, 400);
  } finally {
    await h.close();
  }

  const disabled = await goalHarness((config) => {
    setFixtureTeams(config, ["docs"]);
  });
  try {
    const trigger = (await disabled.app.submitConsole({ text: "document needs" })).trigger;
    const { taskId } = await disabled.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-disabled",
      toolCallId: "start-disabled",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "document needs",
    });
    const source = (await disabled.app.store.tasks.get(taskId))!;
    writeFileSync(join(source.workspacePath, "requirements.md"), "# Requirements\n");
    await disabled.app.store.tasks.complete(
      taskId,
      ["pending", "active", "waiting"],
      "completed",
      {
        outcome: "completed",
        notice: "Ready",
        summary: "Ready",
        artifacts: ["requirements.md"],
        artifactTypes: ["requirements-document"],
      },
    );
    const response = await disabled.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(response.status, 409);
  } finally {
    await disabled.close();
  }
});

it("copies a large requirements document into the plan workspace instead of inlining it", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "large document" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-large",
      toolCallId: "start-large",
      triggerIds: [trigger.id],
      definition: "docs",
      objective: "large document",
    });
    const source = (await h.app.store.tasks.get(taskId))!;
    const largeDocument = "# Requirements\n" + "LARGE_MARKER\n".repeat(4000);
    writeFileSync(join(source.workspacePath, "requirements.md"), largeDocument);
    await h.app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "completed", {
      outcome: "completed",
      notice: "Ready",
      summary: "Ready",
      artifacts: ["requirements.md"],
      artifactTypes: ["requirements-document"],
    });

    const response = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(response.status, 201);
    const body = (await response.json()) as { triggerId: string };
    const routed = await dispatchHandoff(h.app, body.triggerId);
    const child = (await h.app.store.tasks.get(routed.taskId))!;
    assert.doesNotMatch(child.objective, /LARGE_MARKER/);
    assert.match(child.objective, /docs\/handoff-requirements\.md/);
    assert.equal(
      readFileSync(join(child.workspacePath, "docs", "handoff-requirements.md"), "utf8"),
      largeDocument,
    );
  } finally {
    await h.close();
  }
});

async function seedRelationTasks(
  h: Awaited<ReturnType<typeof goalHarness>>,
) {
  const consoleTrigger = await h.app.store.triggers.insert({
    source: "console",
    externalId: "graph-console",
    payloadRef: "graph-console",
    preview: "graph console",
    status: "routed",
  });
  const githubTrigger = await h.app.store.triggers.insert({
    source: "github",
    externalId: "graph-github",
    payloadRef: "graph-github",
    preview: "graph github",
    status: "routed",
  });
  const definition = (id: string) => ({
    id,
    description: id,
    systemPrompt: "test worker",
    model: "test-model",
    tools: [] as string[],
    skills: [] as string[],
  });
  const insert = (input: {
    objective: string;
    definitionId: string;
    originTriggerId: string;
    status: "pending" | "active" | "completed" | "failed" | "cancelled";
    parentTaskId?: string;
    sourceTaskId?: string;
    traceId?: string;
  }) =>
    h.app.store.tasks.insert({
      ownerId: "triage",
      objective: input.objective,
      definition: definition(input.definitionId),
      originTriggerId: input.originTriggerId,
      workspacePath: h.dir,
      status: input.status,
      parentTaskId: input.parentTaskId ?? null,
      sourceTaskId: input.sourceTaskId ?? null,
      traceId: input.traceId,
    });

  const root = await insert({
    objective: "Design API",
    definitionId: "plan",
    originTriggerId: consoleTrigger.id,
    status: "completed",
  });
  const child = await insert({
    objective: "Implement API",
    definitionId: "plan",
    originTriggerId: githubTrigger.id,
    status: "active",
    parentTaskId: root.id,
    sourceTaskId: root.id,
    traceId: root.id,
  });
  const grandchild = await insert({
    objective: "Verify API",
    definitionId: "testing",
    originTriggerId: consoleTrigger.id,
    status: "pending",
    parentTaskId: child.id,
    sourceTaskId: root.id,
    traceId: root.id,
  });
  const unrelated = await insert({
    objective: "Unrelated research",
    definitionId: "plan",
    originTriggerId: githubTrigger.id,
    status: "failed",
  });
  const cancelled = await insert({
    objective: "Canceled cleanup",
    definitionId: "plan",
    originTriggerId: consoleTrigger.id,
    status: "cancelled",
  });
  return { root, child, grandchild, unrelated, cancelled };
}

type TaskListBody = {
  tasks: Array<{ id: string; source: string; runCount: number }>;
  total: number;
  offset: number;
  limit: number;
  counts: Record<string, number>;
};

it("searches, filters and paginates tasks on the server", async () => {
  const h = await goalHarness();
  try {
    const { root, child, grandchild, unrelated, cancelled } =
      await seedRelationTasks(h);

    const all = (await (
      await h.request("/api/tasks?limit=2")
    ).json()) as TaskListBody;
    assert.equal(all.total, 5);
    assert.equal(all.limit, 2);
    assert.equal(all.tasks.length, 2);
    assert.deepEqual(all.counts, {
      all: 5,
      open: 2,
      waiting: 0,
      completed: 1,
      failed: 2,
    });
    assert.ok(["console", "github"].includes(all.tasks[0]!.source));
    assert.equal(typeof all.tasks[0]!.runCount, "number");

    const second = (await (
      await h.request("/api/tasks?limit=2&offset=2")
    ).json()) as TaskListBody;
    assert.equal(second.offset, 2);
    assert.equal(second.tasks.length, 2);
    assert.notEqual(second.tasks[0]!.id, all.tasks[0]!.id);

    const searched = (await (
      await h.request("/api/tasks?q=api&limit=10")
    ).json()) as TaskListBody;
    assert.equal(searched.total, 3);
    assert.deepEqual(
      searched.tasks.map((task) => task.id).sort(),
      [root.id, child.id, grandchild.id].sort(),
    );

    const opened = (await (
      await h.request("/api/tasks?q=api&status=open&limit=10")
    ).json()) as TaskListBody;
    assert.equal(opened.total, 2);
    assert.equal(opened.counts.open, 2);
    assert.deepEqual(
      opened.tasks.map((task) => task.id).sort(),
      [child.id, grandchild.id].sort(),
    );

    const failed = (await (
      await h.request("/api/tasks?status=failed&limit=10")
    ).json()) as TaskListBody;
    assert.deepEqual(
      failed.tasks.map((task) => task.id).sort(),
      [unrelated.id, cancelled.id].sort(),
    );

    const bySource = (await (
      await h.request("/api/tasks?source=github&limit=10")
    ).json()) as TaskListBody;
    assert.deepEqual(
      bySource.tasks.map((task) => task.id).sort(),
      [child.id, unrelated.id].sort(),
    );
    assert.ok(bySource.tasks.every((task) => task.source === "github"));

    const byWorker = (await (
      await h.request("/api/tasks?worker=plan&limit=10")
    ).json()) as TaskListBody;
    assert.deepEqual(
      byWorker.tasks.map((task) => task.id).sort(),
      [root.id, child.id].sort(),
    );

    const byTrace = (await (
      await h.request(`/api/tasks?traceId=${root.id}`)
    ).json()) as { tasks: Array<{ id: string }> };
    assert.deepEqual(
      byTrace.tasks.map((task) => task.id),
      [root.id, child.id, grandchild.id],
    );
  } finally {
    await h.close();
  }
});

it("rejects invalid pagination parameters", async () => {
  const h = await goalHarness();
  try {
    for (const query of ["offset=-1", "limit=0", "limit=101", "offset=1.5"]) {
      const response = await h.request(`/api/tasks?${query}`);
      assert.equal(response.status, 400, query);
    }
  } finally {
    await h.close();
  }
});

it("returns the full relation graph and a focused upstream/downstream graph", async () => {
  const h = await goalHarness();
  try {
    const { root, child, grandchild, unrelated } =
      await seedRelationTasks(h);

    type GraphBody = {
      focusId: string | null;
      nodes: Array<{ id: string; depth: number }>;
      edges: Array<{ id: string; source: string; target: string; kind: string }>;
    };
    const allResponse = await h.request("/api/tasks/graph");
    assert.equal(allResponse.status, 200);
    const all = (await allResponse.json()) as GraphBody;
    assert.equal(all.focusId, null);
    assert.equal(all.nodes.length, 5);
    assert.ok(
      all.edges.some(
        (edge) => edge.source === root.id && edge.target === child.id && edge.kind === "parent",
      ),
    );
    assert.ok(
      all.edges.some(
        (edge) => edge.source === child.id && edge.target === grandchild.id && edge.kind === "parent",
      ),
    );

    const focusResponse = await h.request(`/api/tasks/${child.id}/graph`);
    assert.equal(focusResponse.status, 200);
    const focus = (await focusResponse.json()) as GraphBody;
    assert.equal(focus.focusId, child.id);
    assert.deepEqual(
      focus.nodes.map((node) => node.id).sort(),
      [root.id, child.id, grandchild.id].sort(),
    );
    const depthById = new Map(focus.nodes.map((node) => [node.id, node.depth]));
    assert.equal(depthById.get(root.id), -1);
    assert.equal(depthById.get(child.id), 0);
    assert.equal(depthById.get(grandchild.id), 1);
    assert.ok(!focus.nodes.some((node) => node.id === unrelated.id));

    assert.equal((await h.request("/api/tasks/task_missing/graph")).status, 404);
  } finally {
    await h.close();
  }
});

it("validates a working directory and carries it through routing into the task", async () => {
  const h = await goalHarness((config) => {
    setFixtureTeams(config, ["plan"]);
  });
  try {
    const workdir = join(h.dir, "project-x");
    const response = await h.request("/api/tasks", {
      text: "Goal in a workdir",
      workingDir: workdir,
    });
    assert.equal(response.status, 201);
    const { trigger } = (await response.json()) as { trigger: { id: string } };
    assert.ok(existsSync(join(workdir, ".git")));
    assert.equal((await h.app.store.tasks.list()).length, 0);
    const storedTrigger = (await h.app.store.triggers.get(trigger.id))!;
    assert.equal(readTriggerPayload(h.app.paths, storedTrigger)?.workingDir, workdir);

    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "goal-with-workdir",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Goal in a workdir",
    });
    const task = (await h.app.store.tasks.get(started.taskId))!;
    assert.equal(task.branch, `goal/${started.taskId}`);
    assert.equal(
      task.workspacePath,
      join(h.dir, "workspaces", started.taskId, "repo"),
    );
    assert.equal(h.app.goalWorkspaces.readMeta(started.taskId)?.mode, "worktree");
  } finally {
    await h.close();
  }
});

it("keeps goals without a working directory in a git managed default workspace", async () => {
  const h = await goalHarness((config) => {
    setFixtureTeams(config, ["plan"]);
  });
  try {
    const response = await h.request("/api/tasks", { text: "Default goal" });
    assert.equal(response.status, 201);
    const { trigger } = (await response.json()) as { trigger: { id: string } };
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "default-goal",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "Default goal",
    });
    const task = (await h.app.store.tasks.get(started.taskId))!;

    assert.equal(task.workspacePath, join(h.dir, "workspaces", started.taskId));
    assert.ok(existsSync(join(task.workspacePath, ".git")));
    assert.equal(h.app.goalWorkspaces.readMeta(started.taskId)?.mode, "default");
  } finally {
    await h.close();
  }
});

it("rejects an invalid working directory without creating a task", async () => {
  const h = await goalHarness();
  try {
    const response = await h.request("/api/tasks", {
      text: "Bad workdir",
      workingDir: "bad\u0000dir",
    });
    assert.equal(response.status, 400);
    assert.equal((await h.app.store.tasks.list()).length, 0);
  } finally {
    await h.close();
  }
});

it("continues only terminal tasks through the dedicated API", async () => {
  const h = await goalHarness();
  try {
    const missing = await h.request("/api/tasks/does-not-exist/continue", {});
    assert.equal(missing.status, 404);

    const trigger = (await h.app.submitConsole({ text: "goal to continue" })).trigger;
    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "continuation-source",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "plan",
      objective: "goal to continue",
    });
    const open = await h.request(
      `/api/tasks/${started.taskId}/continue`,
      { objective: "continue" },
    );
    assert.equal(open.status, 409);

    await h.app.store.tasks.complete(started.taskId, ["pending"], "completed", {
      outcome: "completed",
      notice: "done",
      summary: "done",
    });
    const accepted = await h.request(
      `/api/tasks/${started.taskId}/continue`,
      { objective: "continue from the result" },
    );
    assert.equal(accepted.status, 201);
    const body = (await accepted.json()) as {
      trigger: { source: string };
      decision: unknown;
    };
    assert.equal(body.trigger.source, "console");
    const payload = JSON.parse(
      readFileSync(
        join(h.dir, "blobs", (await h.app.store.triggers.get(body.trigger.id))!.payloadRef),
        "utf8",
      ),
    ) as { continueFromTaskId?: string };
    assert.equal(payload.continueFromTaskId, started.taskId);
  } finally {
    await h.close();
  }
});
