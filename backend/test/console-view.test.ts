import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { App } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { ConsoleView } from "../src/api/console-view.js";
import { importSeed } from "../src/catalog/index.js";
import { currentClient } from "../src/storage/client.js";

describe("console read models", () => {
  it("preserves cross-channel routes, run order and task-specific delivery attribution", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-console-"));
    const config = loadConfig(resolve("config.example.yaml"));
    config.instance.data_root = dir;
    config.sources.push({ source: "feishu" });
    const app = await App.create(config);
    try {
      const store = app.store;
      await importSeed(store, resolve("teams/developer"));
      const trigger = await store.triggers.insert({
        source: "feishu",
        externalId: "message-1",
        threadId: "shared-thread",
        actorId: "user",
        payloadRef: "test",
        preview: "fix login",
        status: "routed",
      });
      const task = await store.tasks.insert({
        ownerId: "user",
        objective: "fix login",
        definition: (await store.catalog.getDefinition("plan"))!,
        originTriggerId: trigger.id,
        workspacePath: join(dir, "workspace"),
        status: "active",
      });
      await store.tasks.addSubscription(task.id, "shared-thread");
      const session = await store.sessions.ensure(task.id, "events.jsonl");
      const run = await store.runs.create(session.id);
      await store.inbox.insertOrGet({ target: task.id, triggerId: trigger.id });
      await currentClient().inbox.updateMany({
        where: { target: task.id },
        data: { runId: run.id, status: "accepted" },
      });
      const delivery = await store.deliveries.insert({
        channel: "feishu",
        target: "shared-thread",
        content: "fixed",
        idempotencyKey: `submit:${session.id}:call1`,
      });
      await store.deliveries.insert({
        channel: "feishu",
        target: "shared-thread",
        content: "unrelated task result",
        idempotencyKey: "unrelated",
      });
      await store.toolActions.recordOrGet({
        sessionId: session.id,
        runId: run.id,
        toolCallId: "call1",
        tool: "submit_result",
        result: { ok: true, deliveryId: delivery.id },
      });
      await store.runs.transition(run.id, "pending", "completed");
      const run2 = await store.runs.create(session.id);
      const followup = await store.triggers.insert({
        source: "github",
        externalId: "comment-1",
        threadId: "pr-7",
        actorId: "reviewer",
        payloadRef: "test",
        preview: "also cover retries",
        status: "routed",
      });
      await store.inbox.insertOrGet({ target: task.id, triggerId: followup.id });
      await currentClient().inbox.updateMany({
        where: { triggerId: followup.id },
        data: { runId: run2.id },
      });
      const view = new ConsoleView(app);
      const overview = await view.overview();
      assert.equal(overview.tasks[0]?.source, "feishu");
      assert.equal(overview.tasks[0]?.runCount, 2);
      assert.equal(
        overview.sources.find((s) => s.id === "feishu")?.configured,
        false,
      );
      assert.equal(
        overview.sources.find((s) => s.id === "feishu")?.transport,
        "disabled",
      );
      const flow = (await view.taskFlow(task.id))!;
      assert.deepEqual(
        flow.runs.map((r) => r.id),
        [run.id, run2.id],
      );
      assert.equal(flow.runs[1]?.inputs[0]?.source, "github");
      assert.deepEqual(
        flow.deliveries.map((d) => d.id),
        [delivery.id],
      );
      assert.equal(flow.subscriptions[0]?.threadId, "shared-thread");
      assert.equal((await view.messages("github")).total, 1);
      assert.equal(
        (await view.messages("github")).messages[0]?.routes[0]?.target,
        task.id,
      );
      assert.equal((await view.messages("github", 100)).messages.length, 0);
      assert.equal(await view.taskFlow("does-not-exist"), null);
    } finally {
      await app.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("excludes watchdog from the default message stream and searches by text", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-watchdog-messages-"));
    const config = loadConfig(resolve("config.example.yaml"));
    config.instance.data_root = dir;
    const app = await App.create(config);
    try {
      const store = app.store;
      await importSeed(store, resolve("teams/developer"));
      await store.triggers.insert({
        source: "watchdog",
        externalId: "watchdog-1",
        threadId: "task_stalled_001",
        actorId: "watchdog",
        payloadRef: "test",
        preview: "stalled task needs diagnosis",
        status: "routed",
      });
      await store.triggers.insert({
        source: "console",
        externalId: "console-1",
        threadId: "thread-1",
        actorId: "user",
        payloadRef: "test",
        preview: "regular request",
        status: "routed",
      });
      const view = new ConsoleView(app);
      const all = await view.messages();
      assert.equal(all.total, 1);
      assert.equal(all.messages[0]?.source, "console");

      const watchdog = await view.messages("watchdog");
      assert.equal(watchdog.total, 1);
      assert.equal(watchdog.messages[0]?.preview, "stalled task needs diagnosis");
      assert.equal((await view.messages("watchdog", 0, "diagnosis")).total, 1);
      assert.equal((await view.messages("watchdog", 0, "not-present")).total, 0);
    } finally {
      await app.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("aggregates runtime components and serves router, handoff and delivery messages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osa-runtime-components-"));
    const config = loadConfig(resolve("config.example.yaml"));
    config.instance.data_root = dir;
    const app = await App.create(config);
    try {
      const store = app.store;
      await importSeed(store, resolve("teams/developer"));
      const pendingTrigger = await store.triggers.insert({
        source: "console",
        externalId: "router-pending",
        actorId: "user",
        payloadRef: "test",
        preview: "route this request",
        status: "routed",
      });
      await store.inbox.insertOrGet({
        target: "router",
        triggerId: pendingTrigger.id,
      });
      const routedTask = await store.tasks.insert({
        ownerId: "user",
        objective: "route this request",
        definition: (await store.catalog.getDefinition("plan"))!,
        originTriggerId: pendingTrigger.id,
        workspacePath: join(dir, "workspace"),
        status: "active",
      });
      await store.inbox.insertOrGet({
        target: routedTask.id,
        triggerId: pendingTrigger.id,
      });
      const doneTrigger = await store.triggers.insert({
        source: "console",
        externalId: "router-done",
        actorId: "user",
        payloadRef: "test",
        preview: "routed request finished",
        status: "routed",
      });
      await store.inbox.insertOrGet({ target: "router", triggerId: doneTrigger.id });
      await currentClient().inbox.updateMany({
        where: { triggerId: doneTrigger.id },
        data: { status: "done" },
      });
      const handoff = await store.triggers.insert({
        source: "handoff",
        externalId: "handoff-1",
        payloadRef: "test",
        preview: "handoff to coder",
        status: "routed",
      });
      await store.inbox.insertOrGet({ target: "router", triggerId: handoff.id });
      const pendingDelivery = await store.deliveries.insert({
        channel: "console",
        target: "console",
        content: "waiting reply",
        idempotencyKey: "runtime-pending",
      });
      const sentDelivery = await store.deliveries.insert({
        channel: "console",
        target: "console",
        content: "reply sent",
        idempotencyKey: "runtime-sent",
      });
      await store.deliveries.markSent(sentDelivery.id, "ext-1");

      const view = new ConsoleView(app);
      const overview = await view.overview();
      assert.equal(overview.runtimeComponents.router.pending, 2);
      assert.equal(overview.runtimeComponents.router.processed, 1);
      assert.equal(overview.runtimeComponents.router.messageCount, 3);
      assert.equal(overview.runtimeComponents.handoff.pending, 1);
      assert.equal(overview.runtimeComponents.handoff.processed, 0);
      assert.equal(overview.runtimeComponents.handoff.messageCount, 1);
      assert.equal(overview.runtimeComponents.delivery.pending, 1);
      assert.equal(overview.runtimeComponents.delivery.processed, 1);
      assert.equal(overview.runtimeComponents.delivery.messageCount, 2);
      assert.equal(overview.inbox.total, 4);
      assert.equal(overview.inbox.pending, 3);
      assert.equal(overview.inbox.done, 1);
      assert.equal(overview.inbox.items.length, 4);
      assert.ok(
        overview.inbox.items.some(
          (item) =>
            item.target === "router" && item.preview === "route this request",
        ),
      );

      const routerMessages = await view.messages("router");
      assert.equal(routerMessages.total, 3);
      const pendingMessage = routerMessages.messages.find(
        (m) => m.id === pendingTrigger.id,
      );
      assert.equal(pendingMessage?.routes[0]?.kind, "router");
      assert.equal(pendingMessage?.routes[1]?.kind, "worker");
      assert.equal(pendingMessage?.routes[1]?.workerId, "plan");
      assert.equal(pendingMessage?.routes[1]?.target, routedTask.id);
      assert.equal((await view.messages("router", 0, "finished")).total, 1);
      assert.equal((await view.messages("router", 100)).messages.length, 0);

      assert.equal((await view.messages("handoff")).total, 1);
      const all = await view.messages();
      assert.equal(all.total, 2);
      assert.ok(!all.messages.some((m) => m.source === "handoff"));

      const deliveryMessages = await view.messages("delivery");
      assert.equal(deliveryMessages.total, 2);
      assert.equal(
        deliveryMessages.messages.find((m) => m.id === sentDelivery.id)?.routes[0]
          ?.status,
        "sent",
      );
      assert.equal(
        deliveryMessages.messages.find((m) => m.id === pendingDelivery.id)
          ?.routes[0]?.kind,
        "status",
      );
      assert.equal((await view.messages("delivery", 0, "reply sent")).total, 1);
      assert.equal((await view.messages("delivery", 100)).messages.length, 0);
    } finally {
      await app.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
