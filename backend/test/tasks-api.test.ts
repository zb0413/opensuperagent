import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { ApiServer } from "../src/api/server.js";
import { App } from "../src/app.js";
import { importSeed } from "../src/catalog/index.js";
import { loadConfig } from "../src/config.js";
import { removeTempDir } from "./helpers/harness.js";

async function dispatchHandoff(app: App, triggerId: string) {
  return app.routerTools.startTask({
    sessionId: "router",
    toolCallId: `handoff-dispatch:${triggerId}`,
    runId: `handoff-dispatch:${triggerId}`,
    triggerIds: [triggerId],
    definition: "coding",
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
  await importSeed(app.store, resolve("seed"));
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

it("creates a visible pending task for a new goal even without a configured LLM", async () => {
  const h = await goalHarness();
  try {
    assert.equal(h.app.agentMode, "unconfigured");

    const response = await h.request("/api/tasks", {
      text: "Write a regression test",
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { taskId?: string };
    assert.ok(body.taskId);

    const tasks = await h.app.store.tasks.list();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.id, body.taskId);
    assert.equal(tasks[0]!.objective, "Write a regression test");
    assert.equal(tasks[0]!.status, "pending");
    assert.equal(tasks[0]!.definition.id, "triage");
    assert.notEqual(tasks[0]!.workspacePath, "pending");

    assert.equal((await h.app.store.inbox.listPending("router")).length, 0);
    assert.equal((await h.app.store.inbox.listPending(body.taskId!)).length, 1);

    await h.app.pump();
    assert.equal((await h.app.store.tasks.get(body.taskId!))!.status, "pending");
  } finally {
    await h.close();
  }
});

it("reuses the synchronous task when the router starts the same trigger later", async () => {
  const h = await goalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Reuse this goal" });
    assert.equal(response.status, 201);
    const { taskId, trigger } = (await response.json()) as {
      taskId: string;
      trigger: { id: string };
    };

    const started = await h.app.routerTools.startTask({
      sessionId: "router",
      toolCallId: "deferred-start",
      runId: "test",
      triggerIds: [trigger.id],
      definition: "coding",
      objective: "Reuse this goal",
    });
    assert.deepEqual(started, { taskId, created: false });
    assert.equal((await h.app.store.tasks.list()).length, 1);
  } finally {
    await h.close();
  }
});

it("rejects empty goals and reports when no worker definition is enabled", async () => {
  const h = await goalHarness((config) => {
    config.works = [];
  });
  try {
    const empty = await h.request("/api/tasks", { text: "   " });
    assert.equal(empty.status, 400);
    assert.deepEqual(await empty.json(), { error: "text required" });

    const unavailable = await h.request("/api/tasks", { text: "Blocked goal" });
    assert.equal(unavailable.status, 409);
    assert.equal((await h.app.store.tasks.list()).length, 0);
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

it("hands off an approved requirements document to a coding task once", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "document the needs" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-test",
      toolCallId: "start-requirements",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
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
    assert.equal(body.targetDefinition, "coding");
    const routed = await dispatchHandoff(h.app, body.triggerId);
    const child = (await h.app.store.tasks.get(routed.taskId))!;
    assert.equal(child.definition.id, "coding");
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

it("rejects handoff without a document artifact or when coding is disabled", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "no document" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-invalid",
      toolCallId: "start-without-artifact",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
      objective: "no document",
    });
    await h.app.store.tasks.complete(taskId, ["pending", "active", "waiting"], "completed", {
      outcome: "completed",
      notice: "No document",
      summary: "No document",
      artifacts: [],
    });
    const response = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(response.status, 400);
  } finally {
    await h.close();
  }

  const disabled = await goalHarness((config) => {
    config.works = ["requirements-analysis"];
  });
  try {
    const trigger = (await disabled.app.submitConsole({ text: "document needs" })).trigger;
    const { taskId } = await disabled.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-disabled",
      toolCallId: "start-disabled",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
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

it("copies a large requirements document into the coding workspace instead of inlining it", async () => {
  const h = await goalHarness();
  try {
    const trigger = (await h.app.submitConsole({ text: "large document" })).trigger;
    const { taskId } = await h.app.routerTools.startTask({
      sessionId: "router",
      runId: "handoff-large",
      toolCallId: "start-large",
      triggerIds: [trigger.id],
      definition: "requirements-analysis",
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
    definitionId: "coding",
    originTriggerId: consoleTrigger.id,
    status: "completed",
  });
  const child = await insert({
    objective: "Implement API",
    definitionId: "coding",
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
    definitionId: "research",
    originTriggerId: githubTrigger.id,
    status: "failed",
  });
  const cancelled = await insert({
    objective: "Canceled cleanup",
    definitionId: "research",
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
      await h.request("/api/tasks?worker=coding&limit=10")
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

it("accepts a working directory and puts it under git with a worktree", async () => {
  const h = await goalHarness();
  try {
    const workdir = join(h.dir, "project-x");
    const response = await h.request("/api/tasks", {
      text: "Goal in a workdir",
      workingDir: workdir,
    });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { taskId: string };
    const task = (await h.app.store.tasks.get(body.taskId))!;

    assert.ok(existsSync(join(workdir, ".git")));
    assert.equal(task.branch, `goal/${body.taskId}`);
    assert.equal(task.workspacePath, join(h.dir, "workspaces", body.taskId, "repo"));
    assert.ok(existsSync(join(task.workspacePath, ".git")));

    const meta = h.app.goalWorkspaces.readMeta(body.taskId);
    assert.equal(meta?.mode, "worktree");
    assert.equal(meta?.state, "pending");
  } finally {
    await h.close();
  }
});

it("keeps goals without a working directory in a git managed default workspace", async () => {
  const h = await goalHarness();
  try {
    const response = await h.request("/api/tasks", { text: "Default goal" });
    assert.equal(response.status, 201);
    const body = (await response.json()) as { taskId: string };
    const task = (await h.app.store.tasks.get(body.taskId))!;

    assert.equal(task.workspacePath, join(h.dir, "workspaces", body.taskId));
    assert.ok(existsSync(join(task.workspacePath, ".git")));
    assert.equal(h.app.goalWorkspaces.readMeta(body.taskId)?.mode, "default");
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
