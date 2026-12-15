import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decideRoute } from "../src/ingress/route.js";
import { importSeed } from "../src/catalog/index.js";
import { temporaryStore } from "./helpers/harness.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("storage + routing", () => {
  it("persists agent run receipts for Pi runs", async () => {
    const h = await temporaryStore();
    try {
      assert.equal(await h.store.agentReceipts.get("run_missing"), null);
      await h.store.agentReceipts.begin("run_1", "session_1", "pi");
      assert.deepEqual(
        {
          runId: (await h.store.agentReceipts.get("run_1"))?.runId,
          sessionId: (await h.store.agentReceipts.get("run_1"))?.sessionId,
          agentType: (await h.store.agentReceipts.get("run_1"))?.agentType,
          status: (await h.store.agentReceipts.get("run_1"))?.status,
        },
        {
          runId: "run_1",
          sessionId: "session_1",
          agentType: "pi",
          status: "submitted",
        },
      );
      await h.store.agentReceipts.finish("run_1", "completed");
      assert.equal((await h.store.agentReceipts.get("run_1"))?.status, "completed");
    } finally {
      await h.close();
    }
  });

  it("persists workspace-scoped agent memories", async () => {
    const h = await temporaryStore();
    try {
      const first = await h.store.agentMemories.save({
        workspaceKey: "workspace-a",
        key: "deploy.port",
        title: "Deploy port",
        content: "Port 8080",
        source: "test",
        importance: 7,
      });
      const updated = await h.store.agentMemories.save({
        workspaceKey: "workspace-a",
        key: "deploy.port",
        title: "Deploy port",
        content: "Port 9090",
        source: "test",
        importance: 8,
      });
      assert.equal(updated.id, first.id);
      assert.equal(updated.content, "Port 9090");
      assert.equal(updated.useCount, 0);
      assert.equal(
        await h.store.agentMemories.getByKey("workspace-b", "deploy.port"),
        null,
      );

      await h.store.agentMemories.touch([first.id]);
      assert.equal(
        (await h.store.agentMemories.getByKey("workspace-a", "deploy.port"))?.useCount,
        1,
      );

      assert.equal(
        await h.store.agentMemories.deleteByKey("workspace-b", "deploy.port"),
        false,
      );
      assert.equal(
        await h.store.agentMemories.deleteByKey("workspace-a", "deploy.port"),
        true,
      );
      assert.equal(
        await h.store.agentMemories.getById("workspace-a", first.id),
        null,
      );
    } finally {
      await h.close();
    }
  });

  it("aggregates agent memories by workspace", async () => {
    const h = await temporaryStore();
    try {
      await h.store.agentMemories.save({
        workspaceKey: "workspace-a",
        key: "one",
        title: "One",
        content: "First fact",
        source: "test",
        importance: 5,
      });
      await h.store.agentMemories.save({
        workspaceKey: "workspace-a",
        key: "two",
        title: "Two",
        content: "Second fact",
        source: "test",
        importance: 5,
      });
      await h.store.agentMemories.save({
        workspaceKey: "workspace-b",
        key: "one",
        title: "Other",
        content: "Other fact",
        source: "test",
        importance: 5,
      });
      assert.deepEqual(await h.store.agentMemories.listWorkspaces(), [
        { workspaceKey: "workspace-a", count: 2 },
        { workspaceKey: "workspace-b", count: 1 },
      ]);
    } finally {
      await h.close();
    }
  });

  it("rejects obsolete tools on catalog definitions", async () => {
    const h = await temporaryStore();
    try {
      await importSeed(h.store, join(root, "teams", "developer"));
      const base = (await h.store.catalog.getDefinition("coding"))!;
      const legacy = {
        ...base,
        tools: ["read", "exec", "start", "stop", "skill", "submit_result"],
      };
      await assert.rejects(
        () => h.store.catalog.upsertDefinition(legacy),
        /obsolete or unsupported.*start.*stop/,
      );
      assert.deepEqual(await h.store.catalog.getDefinition(legacy.id), base);
    } finally {
      await h.close();
    }
  });

  it("migrates and imports seed", async () => {
    const h = await temporaryStore();
    try {
      const imported = await importSeed(h.store, join(root, "teams", "developer"));
      assert.ok(imported.definitions.includes("coding"));
      const coding = await h.store.catalog.getDefinition("coding");
      assert.equal(coding?.id, "coding");
    } finally {
      await h.close();
    }
  });

  it("routes every open subscription on a shared thread", async () => {
    const h = await temporaryStore();
    try {
      await importSeed(h.store, join(root, "teams", "developer"));
      const def = (await h.store.catalog.getDefinition("coding"))!;
      const makeTask = (name: string, status: "active" | "completed") =>
        h.store.tasks.insert({
          ownerId: "owner",
          objective: name,
          definition: def,
          originTriggerId: "fixture",
          workspacePath: join(h.dir, name),
          status,
        });
      const first = await makeTask("first", "active");
      const second = await makeTask("second", "active");
      const closed = await makeTask("closed", "completed");
      await h.store.tasks.addSubscription(first.id, "thread-shared");
      await h.store.tasks.addSubscription(second.id, "thread-shared", "executor");
      await h.store.tasks.addSubscription(closed.id, "thread-shared");

      const decision = await decideRoute(h.store, { threadId: "thread-shared" });
      assert.equal(decision.kind, "tasks");
      if (decision.kind !== "tasks") throw new Error("expected tasks");
      assert.deepEqual(
        new Set(decision.taskIds),
        new Set([first.id, second.id]),
      );

      await h.store.tasks.transition(second.id, "active", "completed");
      assert.deepEqual(await decideRoute(h.store, { threadId: "thread-shared" }), {
        kind: "task",
        taskId: first.id,
      });
    } finally {
      await h.close();
    }
  });

  it("defaults the first subscription to executor and later ones to observer", async () => {
    const h = await temporaryStore();
    try {
      await importSeed(h.store, join(root, "teams", "developer"));
      const def = (await h.store.catalog.getDefinition("coding"))!;
      const makeTask = (name: string) =>
        h.store.tasks.insert({
          ownerId: "owner",
          objective: name,
          definition: def,
          originTriggerId: "fixture",
          workspacePath: join(h.dir, name),
          status: "active",
        });
      const first = await makeTask("first");
      const second = await makeTask("second");
      const third = await makeTask("third");

      assert.equal(await h.store.tasks.addSubscription(first.id, "thread-roles"), "executor");
      assert.equal(await h.store.tasks.addSubscription(second.id, "thread-roles"), "observer");
      assert.equal(
        await h.store.tasks.addSubscription(third.id, "thread-roles", "executor"),
        "executor",
      );
      assert.deepEqual(
        new Set((await h.store.tasks.findOpenByThread("thread-roles")).map((t) => t.id)),
        new Set([first.id, third.id]),
      );
      assert.deepEqual(
        (await h.store.tasks.findOpenObserversByThread("thread-roles")).map((t) => t.id),
        [second.id],
      );
      const decision = await decideRoute(h.store, { threadId: "thread-roles" });
      assert.equal(decision.kind, "tasks");
      if (decision.kind !== "tasks") throw new Error("expected tasks");
      assert.deepEqual(new Set(decision.taskIds), new Set([first.id, third.id]));
      assert.deepEqual(decision.observerTaskIds, [second.id]);
      assert.equal((await h.store.threads.get("thread-roles"))?.ownerTaskId, first.id);

      const fourth = await makeTask("fourth");
      await h.store.tasks.transition(first.id, "active", "completed");
      assert.equal(
        await h.store.tasks.addSubscription(fourth.id, "thread-roles", "executor"),
        "executor",
      );
      assert.equal((await h.store.threads.get("thread-roles"))?.ownerTaskId, fourth.id);

      const onlyObserver = await makeTask("only-observer");
      await h.store.tasks.addSubscription(
        onlyObserver.id,
        "thread-observer-only",
        "observer",
      );
      assert.deepEqual(await decideRoute(h.store, { threadId: "thread-observer-only" }), {
        kind: "router",
        observerTaskIds: [onlyObserver.id],
      });
    } finally {
      await h.close();
    }
  });

  it("routes unique subscription to task", async () => {
    const h = await temporaryStore();
    try {
      await importSeed(h.store, join(root, "teams", "developer"));
      const def = (await h.store.catalog.getDefinition("coding"))!;
      const trigger = await h.store.triggers.insert({
        source: "console",
        externalId: "e1",
        threadId: "thread-a",
        actorId: "owner",
        payloadRef: "x",
        preview: "fix bug",
        status: "routed",
      });
      const task = await h.store.tasks.insert({
        ownerId: "owner",
        objective: "fix bug",
        definition: def,
        originTriggerId: trigger.id,
        workspacePath: join(h.dir, "ws"),
        status: "active",
      });
      await h.store.tasks.addSubscription(task.id, "thread-a");
      assert.equal((await h.store.threads.get("thread-a"))?.ownerTaskId, task.id);

      const d = await decideRoute(h.store, { threadId: "thread-a" });
      assert.deepEqual(d, { kind: "task", taskId: task.id });
      const d2 = await decideRoute(h.store, {});
      assert.deepEqual(d2, { kind: "router" });
    } finally {
      await h.close();
    }
  });
});
