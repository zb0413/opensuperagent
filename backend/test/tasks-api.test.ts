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
    const body = (await response.json()) as { taskId: string; triggerId: string; created: boolean };
    assert.equal(body.created, true);
    const child = (await h.app.store.tasks.get(body.taskId))!;
    assert.equal(child.definition.id, "coding");
    assert.notEqual(child.originTriggerId, trigger.id);
    assert.match(child.objective, /build a thing/);
    assert.match(child.objective, /development task breakdown/i);
    assert.ok(existsSync(join(child.workspacePath, "docs", "handoff-requirements.md")));

    const repeated = await h.request(`/api/tasks/${taskId}/handoff`, {});
    assert.equal(repeated.status, 200);
    const repeatedBody = (await repeated.json()) as { taskId: string };
    assert.equal(repeatedBody.taskId, body.taskId);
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
    const body = (await response.json()) as { taskId: string };
    const child = (await h.app.store.tasks.get(body.taskId))!;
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
