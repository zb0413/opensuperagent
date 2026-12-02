import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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
